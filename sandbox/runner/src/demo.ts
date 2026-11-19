import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import type { AgentEvent } from "../../../lib/agents/events";
import { memberEnv } from "./env";
import { Skip } from "./failure";
import type { CommandRunner } from "./exec";
import { LogBatcher } from "./log-batcher";
import { readFrames, type Frame } from "./gif";

export const DEMO_PLAN_FILE = ".pn/demo.json";
export const DEMO_SCRIPT_FILE = ".pn/demo.mjs";
export const FRAMES_DIR = ".pn/frames";
export const INSTALL_TIMEOUT_MS = 3 * 60_000;
export const READY_TIMEOUT_MS = 60_000;
export const SCRIPT_TIMEOUT_MS = 90_000;

export type DemoPlan = { install: string | null; start: string; readyPath: string };

/** Checks the text of `.pn/demo.json`. Throws a plain sentence when it cannot be used. */
export function parseDemoPlan(raw: string): DemoPlan {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("demo.json is not valid JSON.");
  }
  const d = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const start = typeof d.start === "string" ? d.start.trim() : "";
  if (!start || start.length > 500 || start.includes("\n")) throw new Error("demo.json has no usable start command.");
  const install = typeof d.install === "string" && d.install.trim() ? d.install.trim() : null;
  if (install && (install.length > 500 || install.includes("\n"))) throw new Error("demo.json has no usable install command.");
  const readyPath = typeof d.readyPath === "string" ? d.readyPath.trim() : "";
  if (!readyPath.startsWith("/") || readyPath.startsWith("//") || /\s/.test(readyPath)) throw new Error("demo.json readyPath must be a path that starts with /.");
  return { install, start, readyPath };
}

/** The first port of the range that nothing listens on. A range that starts at 0 gets any free port (tests use it). */
export async function findFreePort(start: number, end: number): Promise<number> {
  for (let port = start; port <= end; port++) {
    const free = await new Promise<number | null>((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(null));
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => resolve(typeof address === "object" && address ? address.port : port));
      });
    });
    if (free !== null) return free;
  }
  throw new Error("No port was free for the app.");
}

export type DemoSession = {
  repoDir: string;
  plan: DemoPlan;
  ports: { start: number; end: number };
  exec: CommandRunner;
  emit: (event: AgentEvent) => void;
  /** Wraps a command as a tool row (the run's shell helper), so the member sees it. */
  shell: (spec: { kind: "bash" | "install"; label: string; command: string; timeoutMs: number; cwd: string; env: NodeJS.ProcessEnv }) => Promise<{ code: number; timedOut: boolean }>;
  step: <T>(spec: { kind: "bash"; label: string; detail?: string }, fn: () => Promise<T>) => Promise<T>;
  playwrightPath: string | null;
  browsersPath?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now: () => number;
  remainingMs: () => number;
};

async function waitForReady(s: DemoSession, url: string, exited: () => boolean): Promise<void> {
  const doFetch = s.fetch ?? fetch;
  const sleep = s.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = s.now() + Math.min(READY_TIMEOUT_MS, s.remainingMs());
  while (s.now() < deadline) {
    if (exited()) throw new Skip("The app stopped before it was ready.");
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(3000), redirect: "manual" });
      await res.arrayBuffer().catch(() => undefined);
      if (res.status < 400) return;
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  throw new Skip("The app did not answer within a minute.");
}

/**
 * Runs the member's code, and only with `memberEnv`: install (up to 3 minutes), the app on the first free port, the wait for
 * its ready path (up to 60 seconds), the Playwright script (up to 90 seconds), then the app's whole process tree is killed.
 * Returns the frames the script wrote. Throws a `Skip` when a part fails and no frame is left to use.
 */
export async function recordFrames(s: DemoSession): Promise<Frame[]> {
  if (!s.playwrightPath) throw new Skip("Playwright is not installed here.");
  const { plan, repoDir } = s;
  if (plan.install) {
    s.emit({ kind: "status", verb: "Installing packages" });
    const install = await s.shell({ kind: "install", label: "Install the app's packages", command: plan.install, timeoutMs: Math.min(INSTALL_TIMEOUT_MS, s.remainingMs()), cwd: repoDir, env: memberEnv() });
    if (install.code !== 0) throw new Skip(install.timedOut ? "Installing the app took too long." : "The app's packages could not be installed.");
  }

  await rm(path.join(repoDir, FRAMES_DIR), { recursive: true, force: true });
  s.emit({ kind: "status", verb: "Starting the app" });
  const port = await findFreePort(s.ports.start, s.ports.end);
  const url = `http://127.0.0.1:${port}/`;
  const abort = new AbortController();
  const logs = new LogBatcher({ emit: s.emit, now: s.now });
  let exited = false;
  const app = s.exec(plan.start, { cwd: repoDir, env: memberEnv({ PORT: String(port), PN_DEMO_URL: url }), signal: abort.signal, onOutput: (text) => logs.add(text, "app") }).then((r) => {
    exited = true;
    return r;
  });
  try {
    await s.step({ kind: "bash", label: "Start the app", detail: plan.start }, () => waitForReady(s, `http://127.0.0.1:${port}${plan.readyPath}`, () => exited));
    s.emit({ kind: "status", verb: "Recording the demo" });
    const env = memberEnv({ PORT: String(port), PN_DEMO_URL: url, PN_PLAYWRIGHT: s.playwrightPath, ...(s.browsersPath ? { PLAYWRIGHT_BROWSERS_PATH: s.browsersPath } : {}) });
    const script = await s.shell({ kind: "bash", label: "Record the demo", command: `node ${DEMO_SCRIPT_FILE}`, timeoutMs: Math.min(SCRIPT_TIMEOUT_MS, s.remainingMs()), cwd: repoDir, env });
    const frames = await readFrames(path.join(repoDir, FRAMES_DIR));
    if (script.code !== 0 && frames.length < 2) throw new Skip(script.timedOut ? "The demo script took too long." : "The demo script failed.");
    return frames;
  } finally {
    abort.abort();
    logs.flush();
    await Promise.race([app, new Promise((resolve) => setTimeout(resolve, 5000))]);
  }
}
