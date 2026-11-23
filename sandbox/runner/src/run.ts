import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentEvent } from "../../../lib/agents/events";
import type { RunnerConfig } from "../../../lib/agents/runner-config";
import { findRootAddresses, rootAddressProblem } from "./base-path";
import { memberEnv } from "./env";
import { cleanCopy, firstSentence } from "./copy";
import { DeployError, deployDirectory } from "./deploy";
import { tail } from "./event-map";
import { runCommand, type CommandResult, type CommandRunner } from "./exec";
import { RunFailure, untouched } from "./failure";
import { LoopGuard } from "./guard";
import { LogBatcher } from "./log-batcher";
import { AgentLoop } from "./loop";
import { makePlan } from "./plan";
import { playwrightScreenshot, type ScreenshotFn } from "./screenshot";
import type { CreateSession } from "./session";
import { buildSourceTarball, downloadSource, extractSourceTarball, SourceTooLargeError } from "./source";
import { findLinks, LinkedOutputError, snapshotOutput } from "./snapshot";
import { startStaticServer, type StaticServer } from "./static-server";
import type { Worker } from "./worker";

export const COVER_PATH = "_pn/cover.png";
export const SCREENSHOT_SIZE = { width: 1280, height: 800 };
const BUILD_OUTPUT_DIR = "dist";
const BUILD_FIX_ATTEMPTS = 2;

export type RunDeps = {
  config: RunnerConfig;
  /** The tenant's working directory, where the app is built. */
  cwd: string;
  emit: (event: AgentEvent) => void;
  createSession: CreateSession;
  fetch?: typeof fetch;
  /** Runs commands that project code or the model directs. Defaults to the worker's, then to a direct run (tests). */
  exec?: CommandRunner;
  /** The tenant's unprivileged identity; absent when member commands run as the runner itself. */
  worker?: Worker;
  startServer?: (dir: string, port: number) => Promise<StaticServer>;
  screenshot?: ScreenshotFn;
  buildCommand?: string;
  installCommand?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type Ctx = RunDeps & { exec: CommandRunner; now: () => number; counter: { n: number } };

/** Runs one command as a tool row with its output as log events, and reports how it ended. */
export async function shell(
  ctx: Ctx,
  spec: { kind: "bash" | "install"; label: string; command: string; timeoutMs: number; cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<CommandResult> {
  const callId = `run-${++ctx.counter.n}`;
  ctx.emit({ kind: "tool", callId, tool: spec.kind, label: spec.label, detail: spec.command, state: "running" });
  const logs = new LogBatcher({ emit: ctx.emit, now: ctx.now });
  const started = ctx.now();
  const result = await ctx.exec(spec.command, { cwd: spec.cwd ?? ctx.cwd, timeoutMs: spec.timeoutMs, env: spec.env ?? memberEnv({ CI: "1", PORT: String(ctx.config.ports.start), PN_PORT_START: String(ctx.config.ports.start), PN_PORT_END: String(ctx.config.ports.end) }), onOutput: (text) => logs.add(text, callId) });
  logs.flush();
  const ok = result.code === 0;
  ctx.emit({
    kind: "tool",
    callId,
    tool: spec.kind,
    label: spec.label,
    detail: spec.command,
    state: ok ? "done" : "failed",
    durationMs: ctx.now() - started,
    ...(ok ? {} : { error: tail(result.timedOut ? "The command took too long and was stopped." : result.output || `It exited with code ${result.code}.`, 1000) }),
  });
  return result;
}

/** A tool row for a step the runner does itself, around an async function. Failure of `fn` is reported and rethrown. */
export async function step<T>(ctx: Ctx, spec: { kind: "preview" | "screenshot" | "bash" | "git" | "install"; label: string; detail?: string }, fn: () => Promise<T>): Promise<T> {
  const callId = `run-${++ctx.counter.n}`;
  ctx.emit({ kind: "tool", callId, tool: spec.kind, label: spec.label, detail: spec.detail, state: "running" });
  const started = ctx.now();
  try {
    const value = await fn();
    ctx.emit({ kind: "tool", callId, tool: spec.kind, label: spec.label, detail: spec.detail, state: "done", durationMs: ctx.now() - started });
    return value;
  } catch (err) {
    ctx.emit({ kind: "tool", callId, tool: spec.kind, label: spec.label, detail: spec.detail, state: "failed", durationMs: ctx.now() - started, error: err instanceof Error ? err.message : "It failed." });
    throw err;
  }
}

async function prepareEdit(ctx: Ctx): Promise<void> {
  const { config } = ctx;
  if (!config.source) throw new RunFailure("This edit has no saved source to start from, so the live app was not changed.", false);
  ctx.emit({ kind: "status", verb: "Getting the app" });
  await step(ctx, { kind: "bash", label: "Get the saved source" }, async () => {
    const bytes = await downloadSource({ appsUrl: config.appsUrl, slug: config.source!.slug, token: config.source!.token, fetch: ctx.fetch });
    await extractSourceTarball(bytes, ctx.cwd);
  });
  ctx.emit({ kind: "status", verb: "Installing packages" });
  const command = ctx.installCommand ?? "npm install --no-audit --no-fund";
  const install = await shell(ctx, { kind: "install", label: "Install packages", command, timeoutMs: 8 * 60_000 });
  if (install.code !== 0) throw new RunFailure("The packages of this app could not be installed, so the live app was not changed. Try again.", true);
}

async function buildOnce(ctx: Ctx): Promise<{ ok: boolean; output: string }> {
  ctx.emit({ kind: "status", verb: "Building the app" });
  const result = await shell(ctx, { kind: "bash", label: "Build the app", command: ctx.buildCommand ?? "npm run build", timeoutMs: 5 * 60_000 });
  if (result.code !== 0) return { ok: false, output: result.output };
  const index = await access(path.join(ctx.cwd, BUILD_OUTPUT_DIR, "index.html")).then(
    () => true,
    () => false,
  );
  if (!index) return { ok: false, output: `${result.output}\nThe build finished but there is no ${BUILD_OUTPUT_DIR}/index.html. The build must write its files to ${BUILD_OUTPUT_DIR}.` };
  const links = await findLinks(path.join(ctx.cwd, BUILD_OUTPUT_DIR));
  if (links.length > 0) return { ok: false, output: `${result.output}\nThe build output holds links or special files (${links.slice(0, 5).join(", ")}). Everything in ${BUILD_OUTPUT_DIR} must be a regular file: copy the files instead of linking them.` };
  const rooted = await findRootAddresses(path.join(ctx.cwd, BUILD_OUTPUT_DIR));
  if (rooted.length > 0) return { ok: false, output: `${result.output}\n${rootAddressProblem(rooted, BUILD_OUTPUT_DIR)}` };
  return { ok: true, output: result.output };
}

/** Builds, and on failure sends the output back to the loop for up to two fixes, then to the rescue once. */
async function buildWithFixes(ctx: Ctx, loop: AgentLoop): Promise<void> {
  let result = await buildOnce(ctx);
  for (let attempt = 1; attempt <= BUILD_FIX_ATTEMPTS && !result.ok; attempt++) {
    await loop.fixBuild(tail(result.output, 3000), attempt);
    result = await buildOnce(ctx);
  }
  if (!result.ok && loop.canRescue) {
    await loop.rescue("The build kept failing after two fixes.", tail(result.output, 3000));
    result = await buildOnce(ctx);
  }
  if (!result.ok) throw new RunFailure(`The app would not build after several tries, so ${untouched(ctx.config.mode)}. Try again, or describe the idea more simply.`, true);
}

/**
 * Binds the one port the member's preview address names (`ports.start`), and no other: a later port would be served under the
 * address of the first, so the member would be shown something else, and a process of another tenant holding the port must
 * stop the run, not be shown as the app.
 */
async function listen(ctx: Ctx, dir: string): Promise<StaticServer> {
  const start = ctx.startServer ?? ((d: string, port: number) => startStaticServer(d, port));
  try {
    return await start(dir, ctx.config.ports.start);
  } catch {
    throw new RunFailure(`The preview could not start because its port is in use, so ${untouched(ctx.config.mode)}. Try again.`, true);
  }
}

/** Preview, cover screenshot, then one deploy that makes the new version and its source live together. */
async function publish(ctx: Ctx): Promise<void> {
  const built = path.join(ctx.cwd, BUILD_OUTPUT_DIR);

  // Nothing the project started may keep running, or change files, past this point; what people see is a private copy.
  await ctx.worker?.killAll();
  const scratch = await mkdtemp(path.join(tmpdir(), "pn-publish-"));
  try {
    await publishCopy(ctx, built, path.join(scratch, BUILD_OUTPUT_DIR));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function publishCopy(ctx: Ctx, built: string, dist: string): Promise<void> {
  const { config } = ctx;
  await step(ctx, { kind: "bash", label: "Copy the build output" }, () => snapshotOutput(built, dist)).catch((err) => {
    if (err instanceof LinkedOutputError) throw new RunFailure(`${err.message} The app is ${config.mode === "edit" ? "unchanged" : "not live"}.`, false);
    throw err;
  });

  ctx.emit({ kind: "status", verb: "Starting the preview" });
  const server = await listen(ctx, dist);
  let cover: { width: number; height: number } | null = null;
  try {
    await step(ctx, { kind: "preview", label: "Start the preview", detail: config.previewUrl ?? server.url }, async () => undefined);
    if (config.previewUrl) ctx.emit({ kind: "preview", url: config.previewUrl, reload: config.mode === "edit" });

    ctx.emit({ kind: "status", verb: "Taking a screenshot" });
    try {
      cover = await step(ctx, { kind: "screenshot", label: "Take a screenshot", detail: server.url }, async () => {
        const file = path.join(dist, COVER_PATH);
        await mkdir(path.dirname(file), { recursive: true });
        return (ctx.screenshot ?? playwrightScreenshot)({ url: server.url, file, ...SCREENSHOT_SIZE });
      });
    } catch (err) {
      process.stderr.write(`pn-runner: the screenshot failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  } finally {
    await server.close();
  }

  ctx.emit({ kind: "status", verb: "Publishing the app" });
  const { bytes: source } = await buildSourceTarball(ctx.cwd);
  await step(ctx, { kind: "bash", label: "Publish the app", detail: config.appUrl }, () =>
    deployDirectory({ dir: dist, appsUrl: config.appsUrl, slug: config.slug, version: config.version, token: config.deployToken, source, fetch: ctx.fetch, sleep: ctx.sleep }),
  );
  if (cover) ctx.emit({ kind: "screenshot", url: `${config.appUrl}${COVER_PATH}`, width: cover.width, height: cover.height });
}

function describeFailure(err: unknown, mode: "build" | "edit"): { message: string; retryable: boolean } {
  if (err instanceof RunFailure) return { message: err.message, retryable: err.retryable };
  if (err instanceof SourceTooLargeError) return { message: err.message, retryable: false };
  if (err instanceof DeployError) return { message: `${err.message} The app is ${mode === "edit" ? "unchanged" : "not live"}.`, retryable: true };
  process.stderr.write(`pn-runner: unexpected error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  return { message: `Something went wrong inside the build, and ${untouched(mode)}. Try again.`, retryable: true };
}

/**
 * Runs a whole Ship It run: for an edit, fetch and install the saved source; plan; build with the agent loop; build the
 * project (with fixes); preview, screenshot, deploy with the source staged for the same version; then `done`. Any failure ends in one `error` event
 * with a plain message. Returns true when the run finished.
 */
export async function runShipIt(deps: RunDeps): Promise<boolean> {
  const ctx: Ctx = { ...deps, exec: deps.exec ?? deps.worker?.exec ?? runCommand, now: deps.now ?? Date.now, counter: { n: 0 } };
  const { config } = ctx;
  const guard = new LoopGuard({ maxSteps: config.caps.steps, maxMs: config.caps.minutes * 60_000, now: ctx.now });
  let loop: AgentLoop | null = null;
  try {
    if (config.mode === "edit") await prepareEdit(ctx);
    const plan = await makePlan({ createSession: ctx.createSession, mode: config.mode, request: config.prompt, emit: ctx.emit, cwd: ctx.cwd });
    ctx.emit({ kind: "plan", ...(plan.summary ? { summary: plan.summary } : {}), steps: plan.steps });
    loop = new AgentLoop({ mode: config.mode, request: config.prompt, steps: plan.steps, createSession: ctx.createSession, emit: ctx.emit, cwd: ctx.cwd, guard, now: ctx.now });
    await loop.start();
    await buildWithFixes(ctx, loop);
    loop.tracker.finishAll();
    const summary = firstSentence(loop.finalText) || (plan.summary ? firstSentence(plan.summary) : "") || (config.mode === "edit" ? "Made the change you asked for." : "Built the app you described.");
    await loop.dispose();
    loop = null;
    await publish(ctx);
    ctx.emit({ kind: "done", liveUrl: config.appUrl, summary: cleanCopy(summary) });
    return true;
  } catch (err) {
    loop?.tracker.failActive();
    ctx.emit({ kind: "error", ...describeFailure(err, config.mode) });
    return false;
  } finally {
    await loop?.dispose();
  }
}
