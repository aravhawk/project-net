import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentEvent, ArtifactType, PlanStep } from "../../../lib/agents/events";
import { boundedUnifiedDiff } from "../../../lib/agents/replay/diff";
import { uploadArtifact } from "./artifacts";
import { bucketCommits, CHART_SIZE, chartWindowStart, drawChart, hasEnoughHistory, readCommitDates } from "./chart";
import { assertHasFiles, CloneError, cloneRepository, confirmRepositoryPublic, fetchRecentHistory, RepositoryChanged } from "./clone";
import { cleanCopy, clip } from "./copy";
import { DEMO_PLAN_FILE, parseDemoPlan, recordFrames } from "./demo";
import { runCommand } from "./exec";
import { type Facts, readFacts } from "./facts";
import { RunFailure, Skip } from "./failure";
import { buildGif, FRAME_SIZE, meaningfulFrames, pickCovers } from "./gif";
import { LoopGuard } from "./guard";
import { DEMO_STEP_ID, demoPrompts, READ_STEP_ID, README_STEP_ID, readmePrompts, readmeTooLongPrompt, readPrompts } from "./launch-kit-prompts";
import { runPiStage } from "./launch-kit-stage";
import { writePosts } from "./posts";
import { type Ctx, shell, step, type RunDeps } from "./run";
import { browsersPath, playwrightScreenshot, resolvePlaywrightPath } from "./screenshot";
import { scrubEvent, scrubText } from "./scrub";

export const README_MAX_BYTES = 100_000;
/** Reading a repository is mostly looking, so the loop guard waits longer than for a build before it calls that a loop. */
const IDLE_LIMIT = 25;
const CHART_HISTORY_TIMEOUT_MS = 2 * 60_000;

export type LaunchKitDeps = RunDeps & {
  /** The run token. It is the key of the posts call and a secret to keep out of every text the run emits. */
  runToken: string;
  /** A local repository to clone instead of GitHub. For tests only: the address rule is still checked. */
  cloneSource?: string;
  /** Replaces the check that the repository is still public, made before each git command that holds the token. Without it, a run that clones from `cloneSource` makes none. For tests only. */
  confirmPublic?: () => Promise<void>;
  /** Overrides where Playwright is found (null for not installed). */
  playwrightPath?: string | null;
};

const READ: PlanStep = { id: READ_STEP_ID, title: "Read the repository" };
const DEMO: PlanStep = { id: DEMO_STEP_ID, title: "Record a demo" };
const CHART: PlanStep = { id: "chart", title: "Draw a chart" };
const README: PlanStep = { id: README_STEP_ID, title: "Write the README" };
const POSTS: PlanStep = { id: "posts", title: "Draft the launch posts" };

const OUT_OF_ROOM = "the run used all of its steps or minutes";

const fragment = (text: string) => text.replace(/[.\s]+$/, "").replace(/^./, (c) => c.toLowerCase());

function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function describeFailure(err: unknown, secrets: readonly string[]): { message: string; retryable: boolean } {
  if (err instanceof CloneError) return { message: err.message, retryable: err.retryable };
  if (err instanceof RunFailure) {
    if (err.reason === "usage") return { message: "Your usage is spent for now, so the launch kit stopped. Check Usage in Settings to see when it comes back.", retryable: false };
    if (err.reason === "cap") return { message: "The launch kit ran out of steps or time while it was reading the repository. Try again.", retryable: true };
    if (err.reason === "stuck") return { message: "The launch kit got stuck while it was reading the repository. Try again.", retryable: true };
    if (err.reason === "model") return { message: "The model service had a problem and the launch kit stopped. Try again in a few minutes.", retryable: true };
    return { message: err.message, retryable: err.retryable };
  }
  process.stderr.write(`pn-runner: unexpected error: ${scrubText(err instanceof Error ? (err.stack ?? err.message) : String(err), secrets)}\n`);
  return { message: "Something went wrong inside the launch kit. Try again.", retryable: true };
}

/**
 * Runs a whole Launch Kit run (docs/agents-protocol.md): clone the repository (read only), learn what it is, then make
 * what was asked for, in the order of the plan: a demo GIF and screenshot covers, a chart, a new README and launch posts.
 * The sandbox never pushes: results leave as artifact events (files are uploaded first). Optional outputs that cannot be made
 * are skipped and named in the summary; the run is done when at least one exists. Returns true when it finished.
 */
export async function runLaunchKit(deps: LaunchKitDeps): Promise<boolean> {
  const kit = deps.config.launchKit;
  if (!kit) throw new Error("run.json has no launchKit.");
  const { outputs } = kit;
  const secrets = [kit.token, deps.config.deployToken, deps.runToken];
  const emit = (event: AgentEvent) => deps.emit(scrubEvent(event, secrets));
  const exec = deps.exec ?? deps.worker?.exec ?? runCommand;
  /** Git commands that carry the repository token run as the runner, never as the worker whose files they read. */
  const tokenExec = deps.worker ? runCommand : exec;
  const confirm = deps.confirmPublic ?? (deps.cloneSource ? undefined : () => confirmRepositoryPublic({ repo: kit.repo, repoId: kit.repoId, token: kit.token, fetch: deps.fetch }));
  const now = deps.now ?? Date.now;
  const ctx: Ctx = { ...deps, emit, exec, now, counter: { n: 0 } };
  const repoDir = path.join(deps.cwd, "repo");
  const scratch = path.join(repoDir, ".pn");
  const repoUrl = `https://github.com/${kit.repo}`;
  const guard = new LoopGuard({ maxSteps: deps.config.caps.steps, maxMs: deps.config.caps.minutes * 60_000, now, idleLimit: IDLE_LIMIT });
  const stage = { createSession: deps.createSession, emit, repoDir, guard, rescueBudget: { used: false }, now };

  const wantDemo = outputs.gif || outputs.cover;
  const demoWhat = outputs.gif && outputs.cover ? "the demo GIF and screenshot covers" : outputs.gif ? "the demo GIF" : "the screenshot covers";
  let plan: PlanStep[] = [READ, ...(wantDemo ? [DEMO] : []), ...(outputs.cover ? [CHART] : []), ...(outputs.readme ? [README] : []), ...(outputs.posts ? [POSTS] : [])];
  const made: string[] = [];
  const skipped: string[] = [];
  let active: string | null = null;
  let outOfRoom = false;

  const log = (text: string) => emit({ kind: "log", stream: "stdout", text });
  const begin = (s: PlanStep, verb: string) => {
    active = s.id;
    emit({ kind: "status", verb });
    emit({ kind: "step", stepId: s.id, state: "active" });
  };
  const finish = (s: PlanStep, state: "done" | "failed") => {
    if (active === s.id) active = null;
    emit({ kind: "step", stepId: s.id, state });
  };
  const drop = (s: PlanStep) => {
    plan = plan.filter((p) => p.id !== s.id);
    emit({ kind: "plan", steps: plan });
  };

  const skip = (what: string, why: string) => {
    log(`Skipped ${what}: ${why}.`);
    skipped.push(`${what} because ${why}`);
  };

  /** A stage whose output is optional: a failure skips it, and only a spent allowance (or the run's own caps) ends the run. */
  const optional = async (s: PlanStep, what: string, verb: string, work: () => Promise<void>) => {
    if (outOfRoom || guard.remainingMs() <= 0 || guard.stepCount >= guard.maxSteps) {
      outOfRoom = true;
      skipped.push(`${what} because ${OUT_OF_ROOM}`);
      return;
    }
    begin(s, verb);
    try {
      await work();
      finish(s, "done");
    } catch (err) {
      if (err instanceof RunFailure && err.reason === "usage") throw err;
      finish(s, "failed");
      if (err instanceof Skip) return skip(what, fragment(err.message));
      if (err instanceof RunFailure && err.reason === "cap") {
        outOfRoom = true;
        return skip(what, OUT_OF_ROOM);
      }
      process.stderr.write(`pn-runner: ${what} failed: ${scrubText(err instanceof Error ? err.message : String(err), secrets)}\n`);
      skip(what, err instanceof RunFailure ? "the model could not finish it" : "something went wrong");
    }
  };

  /** One file of a stage: a failure is logged and named in the summary, and the stage goes on. */
  const produce = async (what: string, work: () => Promise<void>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (err) {
      if (err instanceof RunFailure && err.reason === "usage") throw err;
      skip(what, err instanceof Skip ? fragment(err.message) : "it could not be saved");
      return false;
    }
  };

  const publishFile = async (type: ArtifactType, name: string, label: string, file: string, size: { width: number; height: number }) => {
    const bytes = await readFile(file);
    await uploadArtifact({ appsUrl: deps.config.appsUrl, slug: deps.config.slug, token: deps.config.deployToken, name, bytes, contentType: type === "gif" ? "image/gif" : "image/png", fetch: deps.fetch, sleep: deps.sleep });
    emit({ kind: "artifact", type, name, label, bytes: bytes.length, ...size });
  };

  try {
    emit({ kind: "plan", steps: plan });

    begin(READ, "Reading the repository");
    await step(ctx, { kind: "git", label: "Clone the repository", detail: kit.cloneUrl }, async () => {
      await cloneRepository({ repo: kit.repo, branch: kit.branch, cloneUrl: kit.cloneUrl, token: kit.token, dest: repoDir, exec: tokenExec, confirm, localSource: deps.cloneSource, secrets });
      await assertHasFiles(repoDir, exec);
    });
    await mkdir(scratch, { recursive: true });
    await appendFile(path.join(repoDir, ".git", "info", "exclude"), "\n.pn/\n").catch(() => undefined);
    const originalReadme = await readText(path.join(repoDir, "README.md"));

    let facts: Facts | null = null;
    await runPiStage({ ...stage, stepId: READ.id, title: READ.title, role: "read", prompts: readPrompts(kit.repo) }, async (loop) => {
      try {
        facts = await readFacts(repoDir);
      } catch (err) {
        await loop.followUp(`.pn/facts.json cannot be used: ${err instanceof Error ? err.message : "it is missing."} Write it again, then reply with one sentence.`);
        facts = await readFacts(repoDir).catch(() => null);
      }
    });
    if (!facts) throw new RunFailure("The repository could not be understood well enough to go on. Try again.", true);
    const known: Facts = facts;
    finish(READ, "done");

    if (outputs.cover) {
      const chartNow = new Date(now());
      const since = chartWindowStart(chartNow);
      let enough = false;
      try {
        const recent = await fetchRecentHistory({ branch: kit.branch, token: kit.token, repoDir, since, exec: tokenExec, confirm, localSource: Boolean(deps.cloneSource), remoteUrl: deps.cloneSource ? `file://${path.resolve(deps.cloneSource)}` : kit.cloneUrl, timeoutMs: Math.max(1, Math.min(CHART_HISTORY_TIMEOUT_MS, guard.remainingMs())), secrets });
        enough = recent && hasEnoughHistory(bucketCommits(await readCommitDates(exec, repoDir, since), chartNow));
      } catch (err) {
        if (!(err instanceof CloneError) || err instanceof RepositoryChanged) throw err;
        skip("the commits chart", "the commit history could not be read");
      }
      if (!enough) drop(CHART);
    }
    if (wantDemo && !known.webApp) {
      drop(DEMO);
      skip(demoWhat, "this project is not a web app that can be opened in a browser");
    }

    let hasGif = false;
    if (wantDemo && known.webApp) {
      await optional(DEMO, demoWhat, "Preparing the demo", async () => {
        await runPiStage({ ...stage, stepId: DEMO.id, title: DEMO.title, role: "build", prompts: demoPrompts(known) });
        let demoPlan;
        try {
          demoPlan = parseDemoPlan((await readText(path.join(repoDir, DEMO_PLAN_FILE))) ?? "");
        } catch (err) {
          throw new Skip(err instanceof Error && err.message.startsWith("demo.json") ? err.message : "the demo plan was not written");
        }
        const frames = await recordFrames({
          repoDir,
          plan: demoPlan,
          ports: deps.config.ports,
          exec,
          emit,
          shell: (spec) => shell(ctx, spec),
          step: (spec, fn) => step(ctx, spec, fn),
          playwrightPath: deps.playwrightPath !== undefined ? deps.playwrightPath : resolvePlaywrightPath(),
          browsersPath: browsersPath(),
          fetch: deps.fetch,
          sleep: deps.sleep,
          now,
          remainingMs: () => guard.remainingMs(),
        });
        const usable = meaningfulFrames(frames);
        if (usable.length === 0) throw new Skip("the recorded frames were blank");

        let produced = 0;
        if (outputs.gif) {
          emit({ kind: "status", verb: "Building the GIF" });
          const ok = await produce("the demo GIF", async () => {
            const gif = await buildGif({ frames: usable, workDir: scratch, out: path.join(scratch, "demo.gif"), exec, remainingMs: () => guard.remainingMs() });
            if (!gif) throw new Skip("a GIF under 6 MB could not be made from the frames");
            await publishFile("gif", "demo.gif", "Demo", gif.file, { width: gif.width, height: Math.round((gif.width * FRAME_SIZE.height) / FRAME_SIZE.width) });
            made.push("a demo GIF");
          });
          hasGif = ok;
          if (ok) produced += 1;
        }
        if (outputs.cover) {
          emit({ kind: "status", verb: "Choosing covers" });
          const covers = pickCovers(usable);
          let saved = 0;
          for (const [i, frame] of covers.entries()) {
            if (await produce(`cover ${i + 1}`, () => publishFile("cover", `cover-${i + 1}.png`, `Screenshot ${i + 1}`, frame.file, FRAME_SIZE))) saved += 1;
          }
          if (saved) made.push(saved === 1 ? "a screenshot cover" : `${saved} screenshot covers`);
          produced += saved;
        }
        if (produced === 0) throw new Skip("none of the demo files could be made");
      });
    }

    if (plan.some((p) => p.id === CHART.id)) {
      await optional(CHART, "the commits chart", "Drawing the chart", async () => {
        const chart = await drawChart({ repo: kit.repo, repoDir, dir: scratch, exec, screenshot: deps.screenshot ?? playwrightScreenshot, now: new Date(now()) });
        if (!chart) return;
        await publishFile("chart", "chart.png", "Commits per week", chart.file, CHART_SIZE);
        made.push("a commits chart");
      });
    }

    let newReadme: string | null = null;
    if (outputs.readme) {
      await optional(README, "the README", "Writing the README", async () => {
        const file = path.join(repoDir, "README.md");
        let reported = false;
        const readmeEmit = (event: AgentEvent) => {
          if (event.kind === "file" && event.path === "README.md") reported = true;
          emit(event);
        };
        await runPiStage({ ...stage, emit: readmeEmit, stepId: README.id, title: README.title, role: "write", prompts: readmePrompts({ facts: known, repo: kit.repo, withGif: hasGif }) }, async (loop) => {
          for (let attempt = 0; attempt < 2; attempt++) {
            const bytes = Buffer.byteLength((await readText(file)) ?? "");
            if (bytes <= README_MAX_BYTES) return;
            await loop.followUp(readmeTooLongPrompt(bytes, README_MAX_BYTES));
          }
        });
        const text = (await readText(file)) ?? "";
        if (!text.trim() || text === originalReadme) throw new Skip("the README was not changed");
        if (Buffer.byteLength(text) > README_MAX_BYTES) throw new Skip("the new README was over 100 KB");
        if (!reported) {
          const diff = boundedUnifiedDiff("README.md", originalReadme, text);
          if (diff) emit({ kind: "file", path: "README.md", status: originalReadme === null ? "new" : "changed", additions: diff.additions, deletions: diff.deletions, ...(diff.patch.length <= 48 * 1024 ? { patch: diff.patch } : {}) });
        }
        emit({ kind: "artifact", type: "readme", name: "readme.md", label: "README.md", text });
        newReadme = text;
        made.push("a new README");
      });
    }

    if (outputs.posts) {
      await optional(POSTS, "the launch posts", "Drafting the launch posts", async () => {
        const { posts } = await writePosts({ proxyUrl: deps.config.proxyUrl, token: deps.runToken, facts: known, readme: newReadme ?? originalReadme ?? "", repo: kit.repo, repoUrl, remainingMs: () => guard.remainingMs(), fetch: deps.fetch, sleep: deps.sleep });
        if (!posts) throw new Skip("the drafts broke the writing rules twice");
        emit({ kind: "artifact", type: "posts", name: "posts.json", label: "Launch posts", text: JSON.stringify(posts) });
        made.push("the launch posts");
      });
    }

    if (made.length === 0) {
      emit({ kind: "error", message: clip(cleanCopy(`Nothing could be made from this repository${skipped.length ? `: ${list(skipped)}` : ""}.`), 580), retryable: true });
      return false;
    }
    emit({ kind: "done", summary: clip(cleanCopy(`Made ${list(made)}${skipped.length ? `; skipped ${list(skipped)}` : ""}.`), 980) });
    return true;
  } catch (err) {
    if (active) emit({ kind: "step", stepId: active, state: "failed" });
    emit({ kind: "error", ...describeFailure(err, secrets) });
    return false;
  }
}
