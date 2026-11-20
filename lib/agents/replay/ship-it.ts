/**
 * The canonical recorded Ship It run for the prompt "a study timer that roasts you when you check your phone", and a
 * shorter recording of the edit "make the timer red". The recorded run is what the fake sandbox replays in development
 * and what the empty states of /build show. Events follow `lib/agents/events.ts`; `usage` follows what the LLM proxy
 * reports after each model call.
 *
 * Usage units. `usagePct` in `agent_requests` is a percent of the whole OpenCode Go POOL. A member's whole month is
 * 2.25% of the pool (docs/agents.md section 1), so one percent of a member's month is 0.0225% of the pool. A typical
 * Ship It build uses about 4.2% of a month, which is 4.2 * 0.0225 = 0.0945% of the pool, and the seven calls below add up
 * to exactly that. The edit uses about 0.5% of a month, 0.01125% of the pool.
 */

import type { AgentEvent } from "../events";
import { unifiedDiff } from "./diff";
import { STUDY_TIMER_CSS, STUDY_TIMER_HTML, STUDY_TIMER_JS } from "./ship-it-app";
import { RUN_ID_PLACEHOLDER, type ReplayRecording, type ReplayUsage, type TimedEvent, type TimedUsage } from "./types";

export const SHIP_IT_PROMPT = "a study timer that roasts you when you check your phone";
export const EDIT_PROMPT = "make the timer red";

/** The share of a member's month, in percent, that one percent of a member's month is of the pool. */
export const MEMBER_MONTH_SHARE_OF_POOL = 2.25;

const APP_DIR = "/home/user/app";
const PREVIEW_URL = `/api/agents/dev-preview/${RUN_ID_PLACEHOLDER}/`;
const SCREENSHOT_URL = `${PREVIEW_URL}screenshot.png`;

export const SHIP_IT_APP_FILES: Record<string, string> = {
  "index.html": STUDY_TIMER_HTML,
  "style.css": STUDY_TIMER_CSS,
  "script.js": STUDY_TIMER_JS,
};

const BUGGY_JS = STUDY_TIMER_JS.replace("if (remaining <= 0) stop(", "if (remaning <= 0) stop(");

function lineOf(text: string, needle: string): number {
  return text.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

const RED_CSS = STUDY_TIMER_CSS.replace("--accent: #2f5bd8;", "--accent: #d6322b;")
  .replace("--wash: #e9eefc;", "--wash: #fbe9e7;")
  .replace("--accent: #7d9bff;", "--accent: #ff7a6e;")
  .replace("--wash: #1f2540;", "--wash: #3a1f1c;");

export const pct = (n: number) => Math.round(n * 100000) / 100000;

function stretch(event: AgentEvent, scale: number): AgentEvent {
  if (event.kind === "tool" && event.durationMs !== undefined) return { ...event, durationMs: Math.round(event.durationMs * scale) };
  if (event.kind === "reasoning" && event.ms !== undefined) return { ...event, ms: Math.round(event.ms * scale) };
  return event;
}

export class Timeline {
  readonly events: TimedEvent[] = [];
  readonly usage: TimedUsage[] = [];
  private t = 0;

  /** `scale` stretches every gap and every recorded duration, so one script can be paced like a slower or faster model. */
  constructor(private readonly scale = 1) {}

  /** Adds an event `afterMs` after the previous one. */
  at(afterMs: number, event: AgentEvent): this {
    this.t += Math.round(afterMs * this.scale);
    const scaled = this.scale === 1 ? event : stretch(event, this.scale);
    this.events.push({ atMs: this.t, event: scaled });
    return this;
  }

  /** Adds a usage record at the current time, as the proxy reports it when a model call ends. */
  bill(usage: ReplayUsage): this {
    this.usage.push({ atMs: this.t, usage });
    return this;
  }

  get now(): number {
    return this.t;
  }
}

const planCall = (n: number): ReplayUsage => ({
  role: "plan",
  model: "glm-5.3",
  usagePct: pct(n),
  tokens: { in: 1420, out: 1180, cacheRead: 0, cacheWrite: 0 },
});

const buildCall = (n: number, tokens: [number, number, number, number]): ReplayUsage => ({
  role: "build",
  model: "deepseek-v4.1-flash",
  usagePct: pct(n),
  tokens: { in: tokens[0], out: tokens[1], cacheRead: tokens[2], cacheWrite: tokens[3] },
});

function buildShipIt(): ReplayRecording {
  const html = unifiedDiff("index.html", null, STUDY_TIMER_HTML);
  const css = unifiedDiff("style.css", null, STUDY_TIMER_CSS);
  const jsNew = unifiedDiff("script.js", null, BUGGY_JS);
  const jsFix = unifiedDiff("script.js", BUGGY_JS, STUDY_TIMER_JS);
  const typoLine = lineOf(BUGGY_JS, "remaning");
  const lintError = `script.js:${typoLine}:9  error  'remaning' is not defined  no-undef`;

  const tl = new Timeline(2.05);
  tl.at(0, { kind: "status", verb: "Planning" })
    .at(700, {
      kind: "reasoning",
      id: "r1",
      text: "A single page is enough here: a countdown with three session lengths and a button for the moment the member picks up a phone.",
    })
    .at(2300, {
      kind: "reasoning",
      id: "r1",
      text: " The Page Visibility API tells the page when the tab loses focus, so leaving it can trigger a roast without any permissions.",
    })
    .at(2400, {
      kind: "reasoning",
      id: "r1",
      text: " The roasts live in a list inside the script, so the app makes no network requests. Plain HTML, CSS and JavaScript, system fonts.",
    })
    .at(300, { kind: "reasoning", id: "r1", text: "", done: true, ms: 5700 })
    .bill(planCall(0.0123))
    .at(500, {
      kind: "plan",
      summary: "A static page with a timer, a phone button and a list of roasts.",
      steps: [
        { id: "s1", title: "Set up the project" },
        { id: "s2", title: "Write the page and styles" },
        { id: "s3", title: "Write the timer and roast logic" },
        { id: "s4", title: "Lint and build" },
        { id: "s5", title: "Open the preview and take a screenshot" },
      ],
    })
    .at(400, { kind: "step", stepId: "s1", state: "active" })
    .at(100, { kind: "status", verb: "Setting up the project" })
    .at(300, { kind: "tool", callId: "c1", tool: "bash", label: "Create the project folder", detail: "mkdir -p app && cd app && npm init -y", state: "running" })
    .at(700, { kind: "log", stream: "stdout", text: "Wrote to /home/user/app/package.json" })
    .at(200, { kind: "tool", callId: "c1", tool: "bash", label: "Create the project folder", detail: "mkdir -p app && cd app && npm init -y", state: "done", durationMs: 940 })
    .at(300, { kind: "tool", callId: "c2", tool: "install", label: "Install eslint", detail: "npm install --save-dev eslint", state: "running" })
    .at(1400, { kind: "log", stream: "stdout", text: "npm warn using the cached packages from the template" })
    .at(1600, { kind: "log", stream: "stdout", text: "added 71 packages in 3s" })
    .at(400, { kind: "tool", callId: "c2", tool: "install", label: "Install eslint", detail: "npm install --save-dev eslint", state: "done", durationMs: 3700 })
    .at(200, { kind: "step", stepId: "s1", state: "done" })
    .bill(buildCall(0.0105, [2310, 2940, 0, 2100]))
    .at(300, { kind: "step", stepId: "s2", state: "active" })
    .at(100, { kind: "status", verb: "Writing index.html" })
    .at(200, { kind: "tool", callId: "c3", tool: "write", label: "Write index.html", detail: "index.html", state: "running" })
    .at(1800, { kind: "file", path: "index.html", status: "new", additions: html.additions, deletions: html.deletions, patch: html.patch, content: STUDY_TIMER_HTML })
    .at(200, { kind: "tool", callId: "c3", tool: "write", label: "Write index.html", detail: "index.html", state: "done", durationMs: 2000 })
    .at(300, { kind: "status", verb: "Writing style.css" })
    .at(200, { kind: "tool", callId: "c4", tool: "write", label: "Write style.css", detail: "style.css", state: "running" })
    .at(3200, { kind: "file", path: "style.css", status: "new", additions: css.additions, deletions: css.deletions, patch: css.patch, content: STUDY_TIMER_CSS })
    .at(200, { kind: "tool", callId: "c4", tool: "write", label: "Write style.css", detail: "style.css", state: "done", durationMs: 3400 })
    .at(200, { kind: "step", stepId: "s2", state: "done" })
    .bill(buildCall(0.0128, [380, 1720, 4400, 3100]))
    .at(300, { kind: "step", stepId: "s3", state: "active" })
    .at(100, { kind: "status", verb: "Writing script.js" })
    .at(200, { kind: "tool", callId: "c5", tool: "write", label: "Write script.js", detail: "script.js", state: "running" })
    .at(5200, { kind: "file", path: "script.js", status: "new", additions: jsNew.additions, deletions: jsNew.deletions, patch: jsNew.patch, content: BUGGY_JS })
    .at(200, { kind: "tool", callId: "c5", tool: "write", label: "Write script.js", detail: "script.js", state: "done", durationMs: 5400 })
    .at(200, { kind: "step", stepId: "s3", state: "done" })
    .bill(buildCall(0.0166, [410, 2460, 7500, 3300]))
    .at(300, { kind: "step", stepId: "s4", state: "active" })
    .at(100, { kind: "status", verb: "Checking the code" })
    .at(300, { kind: "tool", callId: "c6", tool: "bash", label: "Lint script.js", detail: "npx eslint script.js", state: "running" })
    .at(1500, { kind: "log", stream: "stderr", text: "/home/user/app/script.js" })
    .at(100, { kind: "log", stream: "stderr", text: lintError })
    .at(100, { kind: "log", stream: "stderr", text: "1 problem (1 error, 0 warnings)" })
    .at(200, { kind: "tool", callId: "c6", tool: "bash", label: "Lint script.js", detail: "npx eslint script.js", state: "failed", durationMs: 1900, error: `${lintError}\n1 problem (1 error, 0 warnings)` })
    .at(400, { kind: "status", verb: "Reading the lint error" })
    .at(300, { kind: "reasoning", id: "r2", text: `The tick function reads \`remaning\`, a typo for \`remaining\`. At runtime the first tick would throw and the timer would freeze, so the fix goes in before the build.`, done: true, ms: 2600 })
    .bill(buildCall(0.0159, [920, 640, 11400, 600]))
    .at(300, { kind: "status", verb: "Fixing script.js" })
    .at(200, { kind: "tool", callId: "c7", tool: "edit", label: "Fix script.js", detail: "script.js", state: "running" })
    .at(1100, { kind: "file", path: "script.js", status: "changed", additions: jsFix.additions, deletions: jsFix.deletions, patch: jsFix.patch })
    .at(200, { kind: "tool", callId: "c7", tool: "edit", label: "Fix script.js", detail: "script.js", state: "done", durationMs: 1300 })
    .at(300, { kind: "status", verb: "Checking the code" })
    .at(200, { kind: "tool", callId: "c8", tool: "bash", label: "Lint script.js", detail: "npx eslint script.js", state: "running" })
    .at(1700, { kind: "tool", callId: "c8", tool: "bash", label: "Lint script.js", detail: "npx eslint script.js", state: "done", durationMs: 1700, output: "No problems found." })
    .at(300, { kind: "status", verb: "Building" })
    .at(200, { kind: "tool", callId: "c9", tool: "bash", label: "Build the app", detail: "npm run build", state: "running" })
    .at(500, { kind: "log", stream: "stdout", text: "> study-timer@1.0.0 build" })
    .at(300, { kind: "log", stream: "stdout", text: "> node build.js" })
    .at(600, { kind: "log", stream: "stdout", text: "copied index.html (1.2 kB)" })
    .at(150, { kind: "log", stream: "stdout", text: "copied style.css (2.6 kB)" })
    .at(150, { kind: "log", stream: "stdout", text: "copied script.js (2.8 kB)" })
    .at(400, { kind: "log", stream: "stdout", text: "built 3 files, 6.6 kB total, in 0.4s" })
    .at(200, { kind: "tool", callId: "c9", tool: "bash", label: "Build the app", detail: "npm run build", state: "done", durationMs: 2300 })
    .at(200, { kind: "step", stepId: "s4", state: "done" })
    .bill(buildCall(0.0132, [260, 520, 12000, 0]))
    .at(300, { kind: "step", stepId: "s5", state: "active" })
    .at(100, { kind: "status", verb: "Starting the preview" })
    .at(200, { kind: "tool", callId: "c10", tool: "preview", label: "Start the preview", detail: "npx serve dist -l 3000", state: "running" })
    .at(1400, { kind: "log", stream: "stdout", text: "Serving dist on port 3000" })
    .at(600, { kind: "preview", url: PREVIEW_URL })
    .at(200, { kind: "tool", callId: "c10", tool: "preview", label: "Start the preview", detail: "npx serve dist -l 3000", state: "done", durationMs: 2200 })
    .at(400, { kind: "status", verb: "Checking the preview" })
    .at(200, { kind: "tool", callId: "c11", tool: "screenshot", label: "Take a screenshot", detail: PREVIEW_URL, state: "running" })
    .at(2400, { kind: "screenshot", url: SCREENSHOT_URL, width: 1280, height: 800 })
    .at(200, { kind: "tool", callId: "c11", tool: "screenshot", label: "Take a screenshot", detail: PREVIEW_URL, state: "done", durationMs: 2600 })
    .at(200, { kind: "step", stepId: "s5", state: "done" })
    .at(300, { kind: "status", verb: "Writing the summary" })
    .at(400, { kind: "message", id: "m1", text: "The study timer is ready. " })
    .at(500, { kind: "message", id: "m1", text: "It counts down 15, 25 or 45 minutes, and it roasts you when you leave the tab for three seconds or more. " })
    .at(500, { kind: "message", id: "m1", text: "There is also a button for the times you pick up your phone without leaving the page.", done: true })
    .bill(buildCall(0.0132, [310, 410, 12600, 0]))
    .at(400, {
      kind: "done",
      liveUrl: PREVIEW_URL,
      summary: "A study timer with three session lengths that roasts you when you leave the tab or tap the phone button.",
    });

  return {
    id: "ship-it",
    prompt: SHIP_IT_PROMPT,
    events: tl.events,
    usage: tl.usage,
    files: SHIP_IT_APP_FILES,
    filesAtMs: tl.events.find((e) => e.event.kind === "tool" && e.event.callId === "c9")!.atMs,
    appDir: APP_DIR,
  };
}

function buildEdit(): ReplayRecording {
  const css = unifiedDiff("style.css", STUDY_TIMER_CSS, RED_CSS);
  const tl = new Timeline();
  tl.at(0, { kind: "status", verb: "Planning" })
    .at(600, { kind: "reasoning", id: "r1", text: "The accent color is one custom property in style.css, used by the ring, the primary button and the pressed preset. Changing it, and its wash, recolors the whole timer.", done: true, ms: 2100 })
    .bill({ role: "build", model: "deepseek-v4.1-flash", usagePct: 0.00712, tokens: { in: 5200, out: 360, cacheRead: 0, cacheWrite: 5200 } })
    .at(300, { kind: "plan", steps: [{ id: "e1", title: "Change the accent color" }, { id: "e2", title: "Reload the preview" }] })
    .at(300, { kind: "step", stepId: "e1", state: "active" })
    .at(100, { kind: "status", verb: "Reading style.css" })
    .at(200, { kind: "tool", callId: "e-c1", tool: "read", label: "Read style.css", detail: "style.css", state: "running" })
    .at(500, { kind: "tool", callId: "e-c1", tool: "read", label: "Read style.css", detail: "style.css", state: "done", durationMs: 480 })
    .at(300, { kind: "status", verb: "Editing style.css" })
    .at(200, { kind: "tool", callId: "e-c2", tool: "edit", label: "Edit style.css", detail: "style.css", state: "running" })
    .at(1600, { kind: "file", path: "style.css", status: "changed", additions: css.additions, deletions: css.deletions, patch: css.patch })
    .at(200, { kind: "tool", callId: "e-c2", tool: "edit", label: "Edit style.css", detail: "style.css", state: "done", durationMs: 1800 })
    .at(200, { kind: "step", stepId: "e1", state: "done" })
    .at(300, { kind: "step", stepId: "e2", state: "active" })
    .at(100, { kind: "status", verb: "Checking the preview" })
    .at(200, { kind: "tool", callId: "e-c3", tool: "bash", label: "Build the app", detail: "npm run build", state: "running" })
    .at(900, { kind: "log", stream: "stdout", text: "built 3 files, 6.6 kB total, in 0.3s" })
    .at(200, { kind: "tool", callId: "e-c3", tool: "bash", label: "Build the app", detail: "npm run build", state: "done", durationMs: 1100 })
    .at(300, { kind: "preview", url: PREVIEW_URL, reload: true })
    .at(300, { kind: "tool", callId: "e-c4", tool: "screenshot", label: "Take a screenshot", detail: PREVIEW_URL, state: "running" })
    .at(2000, { kind: "screenshot", url: SCREENSHOT_URL, width: 1280, height: 800 })
    .at(200, { kind: "tool", callId: "e-c4", tool: "screenshot", label: "Take a screenshot", detail: PREVIEW_URL, state: "done", durationMs: 2200 })
    .at(200, { kind: "step", stepId: "e2", state: "done" })
    .at(300, { kind: "message", id: "m1", text: "The timer is red now: the ring, the Start button and the selected session length all use the new color.", done: true })
    .bill({ role: "build", model: "deepseek-v4.1-flash", usagePct: 0.00413, tokens: { in: 240, out: 180, cacheRead: 5600, cacheWrite: 0 } })
    .at(300, { kind: "done", liveUrl: PREVIEW_URL, summary: "The timer accent color is red in light and dark mode." });

  return {
    id: "edit-red",
    prompt: EDIT_PROMPT,
    events: tl.events,
    usage: tl.usage,
    files: { "style.css": RED_CSS },
    filesAtMs: tl.events.find((e) => e.event.kind === "file")!.atMs,
    appDir: APP_DIR,
  };
}

export const SHIP_IT_RECORDING: ReplayRecording = buildShipIt();
export const EDIT_RED_RECORDING: ReplayRecording = buildEdit();
