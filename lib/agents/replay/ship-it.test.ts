import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_KINDS, TOOL_KINDS, type AgentEvent } from "../events";
import { STUDY_TIMER_CSS, STUDY_TIMER_HTML, STUDY_TIMER_JS } from "./ship-it-app";
import {
  EDIT_PROMPT,
  EDIT_RED_RECORDING,
  MEMBER_MONTH_SHARE_OF_POOL,
  SHIP_IT_APP_FILES,
  SHIP_IT_PROMPT,
  SHIP_IT_RECORDING,
} from "./ship-it";
import type { ReplayRecording } from "./types";

const str = (v: unknown) => typeof v === "string" && v.length > 0;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** A runtime check of each variant of the AgentEvent type in lib/agents/events.ts. */
function validEvent(event: AgentEvent): boolean {
  switch (event.kind) {
    case "plan":
      return event.steps.length > 0 && event.steps.every((s) => str(s.id) && str(s.title));
    case "step":
      return str(event.stepId) && ["active", "done", "failed"].includes(event.state);
    case "status":
      return str(event.verb);
    case "reasoning":
      return str(event.id) && typeof event.text === "string";
    case "tool":
      return (
        str(event.callId) &&
        (TOOL_KINDS as readonly string[]).includes(event.tool) &&
        str(event.label) &&
        ["running", "done", "failed"].includes(event.state)
      );
    case "file":
      return str(event.path) && ["new", "changed"].includes(event.status) && num(event.additions) && num(event.deletions);
    case "log":
      return ["stdout", "stderr"].includes(event.stream) && typeof event.text === "string";
    case "preview":
    case "screenshot":
      return str(event.url);
    case "artifact":
      return str(event.name) && str(event.type);
    case "message":
      return str(event.id) && typeof event.text === "string";
    case "needs_input":
      return str(event.question);
    case "done":
      return true;
    case "error":
      return str(event.message);
  }
}

const recordings: Array<[string, ReplayRecording]> = [
  ["ship it", SHIP_IT_RECORDING],
  ["edit", EDIT_RED_RECORDING],
];

describe.each(recordings)("the %s recording", (_name, recording) => {
  it("holds only valid events, and every event kind is a known one", () => {
    for (const { event } of recording.events) {
      expect(validEvent(event), JSON.stringify(event)).toBe(true);
      expect(EVENT_KINDS).toContain(event.kind);
    }
  });

  it("is ordered: atMs never goes backwards, and usage lies inside the run", () => {
    const times = recording.events.map((e) => e.atMs);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times[0]).toBe(0);
    const end = times[times.length - 1];
    for (const { atMs } of recording.usage) expect(atMs).toBeLessThanOrEqual(end);
    const usageTimes = recording.usage.map((u) => u.atMs);
    expect(usageTimes).toEqual([...usageTimes].sort((a, b) => a - b));
  });

  it("ends with done and has nothing after it", () => {
    const kinds = recording.events.map((e) => e.event.kind);
    expect(kinds.at(-1)).toBe("done");
    expect(kinds.filter((k) => k === "done")).toHaveLength(1);
  });

  it("moves at most one plan step to active at a time, and finishes every step it starts", () => {
    let active: string | null = null;
    const done = new Set<string>();
    for (const { event } of recording.events) {
      if (event.kind !== "step") continue;
      if (event.state === "active") {
        expect(active).toBeNull();
        active = event.stepId;
      } else {
        expect(active).toBe(event.stepId);
        done.add(event.stepId);
        active = null;
      }
    }
    expect(active).toBeNull();
    const plan = recording.events.find((e) => e.event.kind === "plan")!.event;
    if (plan.kind !== "plan") throw new Error("unreachable");
    expect([...done].sort()).toEqual(plan.steps.map((s) => s.id).sort());
  });

  it("starts every tool call before it ends it, with the same callId", () => {
    const running = new Set<string>();
    for (const { event } of recording.events) {
      if (event.kind !== "tool") continue;
      if (event.state === "running") running.add(event.callId);
      else {
        expect(running.has(event.callId), event.callId).toBe(true);
        running.delete(event.callId);
      }
    }
    expect(running.size).toBe(0);
  });

  it("writes copy that follows the design rules", () => {
    const text = JSON.stringify(recording.events.map((e) => e.event)) + JSON.stringify(Object.values(recording.files).length);
    const visible = recording.events.flatMap(({ event }) => {
      if (event.kind === "status") return [event.verb];
      if (event.kind === "tool") return [event.label];
      if (event.kind === "message" || event.kind === "reasoning") return [event.text];
      if (event.kind === "plan") return event.steps.map((s) => s.title);
      if (event.kind === "done") return [event.summary ?? ""];
      return [];
    });
    expect(text.length).toBeGreaterThan(0);
    for (const line of visible) {
      expect(line).not.toMatch(/[\u2013\u2014!]/);
      expect(line).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("reports usage records of the plan and build roles with real token counts", () => {
    expect(recording.usage.length).toBeGreaterThan(0);
    for (const { usage } of recording.usage) {
      expect(["plan", "build"]).toContain(usage.role);
      expect(usage.usagePct).toBeGreaterThan(0);
      expect(usage.tokens.in + usage.tokens.out).toBeGreaterThan(0);
    }
  });
});

describe("the Ship It recording", () => {
  const events = SHIP_IT_RECORDING.events;
  const kinds = new Set(events.map((e) => e.event.kind));

  it("is for the canonical prompt and runs about 90 seconds with 60 to 90 events", () => {
    expect(SHIP_IT_RECORDING.prompt).toBe(SHIP_IT_PROMPT);
    expect(events.length).toBeGreaterThanOrEqual(60);
    expect(events.length).toBeLessThanOrEqual(90);
    const end = events.at(-1)!.atMs;
    expect(end).toBeGreaterThanOrEqual(80_000);
    expect(end).toBeLessThanOrEqual(100_000);
  });

  it("covers planning, a five step plan, install, writes, build log, preview, screenshot and a final message", () => {
    for (const kind of ["status", "reasoning", "plan", "step", "tool", "file", "log", "preview", "screenshot", "message", "done"]) {
      expect(kinds.has(kind as AgentEvent["kind"]), kind).toBe(true);
    }
    const plan = events.find((e) => e.event.kind === "plan")!.event;
    expect(plan.kind === "plan" && plan.steps).toHaveLength(5);
    expect(events.some((e) => e.event.kind === "tool" && e.event.tool === "install")).toBe(true);
    expect(events.some((e) => e.event.kind === "reasoning" && e.event.done && e.event.ms)).toBe(true);
    expect(events.filter((e) => e.event.kind === "message").some((e) => e.event.kind === "message" && e.event.done)).toBe(true);
  });

  it("shows one tool call failing on a lint error and then the same file fixed and the check passing", () => {
    const failed = events.filter((e) => e.event.kind === "tool" && e.event.state === "failed");
    expect(failed).toHaveLength(1);
    const failure = failed[0].event;
    expect(failure.kind === "tool" && failure.error).toMatch(/no-undef/);
    const after = events.filter((e) => e.atMs > failed[0].atMs);
    const fix = after.find((e) => e.event.kind === "file")!.event;
    expect(fix.kind === "file" && fix.status).toBe("changed");
    const passes = after.filter((e) => e.event.kind === "tool" && e.event.state === "done" && e.event.detail === "npx eslint script.js");
    expect(passes).toHaveLength(1);
  });

  it("carries real patches whose counts match their lines", () => {
    for (const { event } of events) {
      if (event.kind !== "file") continue;
      expect(event.patch).toBeTruthy();
      const body = event.patch!.split("\n");
      expect(body.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length).toBe(event.additions);
      expect(body.filter((l) => l.startsWith("-") && !l.startsWith("---")).length).toBe(event.deletions);
      if (event.status === "new") expect(event.content).toBeTruthy();
    }
  });

  it("applies the script.js patch to the buggy version to give the shipped file", () => {
    const files = events.flatMap((e) => (e.event.kind === "file" && e.event.path === "script.js" ? [e.event] : []));
    expect(files).toHaveLength(2);
    const [first, second] = files;
    const dir = mkdtempSync(path.join(tmpdir(), "pn-ship-"));
    try {
      writeFileSync(path.join(dir, "script.js"), first.content!);
      writeFileSync(path.join(dir, "fix.patch"), second.patch!);
      execFileSync("git", ["apply", "--unsafe-paths", "-p1", "fix.patch"], { cwd: dir });
      expect(readFileSync(path.join(dir, "script.js"), "utf8")).toBe(STUDY_TIMER_JS);
      expect(first.content).toContain("remaning");
      expect(STUDY_TIMER_JS).not.toContain("remaning");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds up to about 4.2% of a member's month, which is about 0.0945% of the pool", () => {
    const pool = SHIP_IT_RECORDING.usage.reduce((sum, u) => sum + u.usage.usagePct, 0);
    expect(pool).toBeCloseTo(0.0945, 4);
    expect(pool / (MEMBER_MONTH_SHARE_OF_POOL / 100)).toBeCloseTo(4.2, 1);
    expect(SHIP_IT_RECORDING.usage.map((u) => u.usage.role)).toContain("plan");
    expect(SHIP_IT_RECORDING.usage.map((u) => u.usage.role)).toContain("build");
  });

  it("builds the three files of the app when the build step starts", () => {
    expect(Object.keys(SHIP_IT_RECORDING.files).sort()).toEqual(["index.html", "script.js", "style.css"]);
    const build = events.find((e) => e.event.kind === "tool" && e.event.callId === "c9")!;
    expect(SHIP_IT_RECORDING.filesAtMs).toBe(build.atMs);
  });
});

describe("the edit recording", () => {
  it("is for \"make the timer red\" and is shorter than the build", () => {
    expect(EDIT_RED_RECORDING.prompt).toBe(EDIT_PROMPT);
    expect(EDIT_RED_RECORDING.events.length).toBeGreaterThanOrEqual(15);
    expect(EDIT_RED_RECORDING.events.length).toBeLessThan(SHIP_IT_RECORDING.events.length / 2);
    expect(EDIT_RED_RECORDING.events.at(-1)!.atMs).toBeLessThan(SHIP_IT_RECORDING.events.at(-1)!.atMs / 2);
  });

  it("reloads the preview and ships a red stylesheet that differs from the original", () => {
    expect(EDIT_RED_RECORDING.events.some((e) => e.event.kind === "preview" && e.event.reload)).toBe(true);
    const css = EDIT_RED_RECORDING.files["style.css"];
    expect(css).toContain("--accent: #d6322b;");
    expect(css).not.toContain("--accent: #2f5bd8;");
    const pool = EDIT_RED_RECORDING.usage.reduce((sum, u) => sum + u.usage.usagePct, 0);
    expect(pool).toBeCloseTo(0.01125, 5);
  });
});

describe("the study timer app", () => {
  it("fits in 8 KB", () => {
    const bytes = Object.values(SHIP_IT_APP_FILES).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
    expect(bytes).toBeLessThan(8 * 1024);
  });

  it("makes no external request and uses system fonts only", () => {
    for (const text of [STUDY_TIMER_HTML, STUDY_TIMER_CSS, STUDY_TIMER_JS]) {
      expect(text).not.toMatch(/https?:\/\//);
      expect(text).not.toMatch(/@import|@font-face|fetch\(|XMLHttpRequest|WebSocket/);
    }
    expect(STUDY_TIMER_CSS).toMatch(/font-family:\s*ui-sans-serif, system-ui/);
  });

  it("links its own stylesheet and script", () => {
    expect(STUDY_TIMER_HTML).toContain('href="style.css"');
    expect(STUDY_TIMER_HTML).toContain('src="script.js"');
  });

  it("runs: the script parses and counts down, roasts on a phone tap and resets", async () => {
    const calls: Record<string, ((...a: unknown[]) => void)[]> = {};
    const nodes: Record<string, { textContent: string; style: { setProperty(): void }; addEventListener(n: string, f: () => void): void; setAttribute(): void; dataset: Record<string, string> }> = {};
    const node = (id: string) =>
      (nodes[id] ??= {
        textContent: "",
        style: { setProperty() {} },
        addEventListener: (name, fn) => ((calls[`${id}:${name}`] ??= []).push(fn), undefined),
        setAttribute() {},
        dataset: {},
      });
    const doc = {
      title: "",
      hidden: false,
      getElementById: node,
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
    let tick: (() => void) | null = null;
    const run = new Function("document", "setInterval", "clearInterval", "Date", STUDY_TIMER_JS);
    run(doc, (fn: () => void) => ((tick = fn), 1), () => (tick = null), Date);
    expect(nodes.time.textContent).toBe("25:00");
    calls["start:click"][0]();
    expect(nodes.start.textContent).toBe("Pause");
    tick!();
    tick!();
    expect(nodes.time.textContent).toBe("24:58");
    calls["phone:click"][0]();
    expect(nodes["count"].textContent).toBe("Phone checks this session: 1");
    expect(nodes["roast-text"].textContent).not.toBe("Nothing to roast yet.");
    calls["reset:click"][0]();
    expect(nodes.time.textContent).toBe("25:00");
    expect(nodes["count"].textContent).toBe("Phone checks this session: 0");
  });
});
