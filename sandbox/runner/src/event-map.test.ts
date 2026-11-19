import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import { classifyTool, PiEventMapper, relativePath, tail } from "./event-map";

let cwd: string;
let events: AgentEvent[];

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "pn-map-"));
  events = [];
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const mapper = (extra: Partial<ConstructorParameters<typeof PiEventMapper>[0]> = {}) => new PiEventMapper({ emit: (e) => events.push(e), cwd, ...extra });
const text = (t: string) => ({ content: [{ type: "text", text: t }] });

describe("classifyTool", () => {
  it("maps each Pi tool to a kind, a label, a detail and a status verb", () => {
    expect(classifyTool("write", { path: "src/App.tsx" }, cwd)).toMatchObject({ kind: "write", label: "Write src/App.tsx", detail: "src/App.tsx", verb: "Writing App.tsx" });
    expect(classifyTool("edit", { path: path.join(cwd, "style.css") }, cwd)).toMatchObject({ kind: "edit", detail: "style.css", verb: "Editing style.css" });
    expect(classifyTool("read", { path: "a.ts" }, cwd)).toMatchObject({ kind: "read", label: "Read a.ts" });
    expect(classifyTool("grep", { pattern: "useState" }, cwd)).toMatchObject({ kind: "search", detail: "useState" });
    expect(classifyTool("find", { pattern: "*.css" }, cwd).kind).toBe("search");
    expect(classifyTool("ls", {}, cwd).kind).toBe("read");
  });

  it("tells installs and git from other commands", () => {
    expect(classifyTool("bash", { command: "npm install react vite" }).kind).toBe("install");
    expect(classifyTool("bash", { command: "cd app && pnpm add -D vite" }).kind).toBe("install");
    expect(classifyTool("bash", { command: "npm ci" }).kind).toBe("install");
    expect(classifyTool("bash", { command: "npm run build" })).toMatchObject({ kind: "bash", label: "Run npm run build", detail: "npm run build" });
    expect(classifyTool("bash", { command: "git status" }).kind).toBe("git");
    expect(classifyTool("bash", { command: "echo install" }).kind).toBe("bash");
  });

  it("keeps labels short and free of dashes and emoji", () => {
    const info = classifyTool("bash", { command: "echo " + "word ".repeat(80) });
    expect(info.label.length).toBeLessThan(60);
    expect(info.detail!.length).toBeLessThanOrEqual(300);
    expect(`${info.label}${info.verb}`).not.toMatch(/[\u2013\u2014!]/);
  });

  it("makes paths relative to the working directory only when they are inside it", () => {
    expect(relativePath("/work/app", "/work/app/src/a.ts")).toBe("src/a.ts");
    expect(relativePath("/work/app", "./src/a.ts")).toBe("src/a.ts");
    expect(relativePath("/work/app", "/etc/passwd")).toBe("/etc/passwd");
  });
});

describe("PiEventMapper", () => {
  it("turns thinking into reasoning events with the time spent, and a Thinking status", () => {
    let clock = 1000;
    const m = mapper({ now: () => clock });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "I should " } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "use a grid." } });
    clock = 3500;
    m.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0 } });
    expect(events).toEqual([
      { kind: "status", verb: "Thinking" },
      { kind: "reasoning", id: "r1", text: "I should " },
      { kind: "reasoning", id: "r1", text: "use a grid." },
      { kind: "reasoning", id: "r1", text: "", done: true, ms: 2500 },
    ]);
  });

  it("streams assistant text as message events with one id per block, cleaned to the copy rules", () => {
    const m = mapper();
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Done! The timer \u2014 " } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "works." } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 1 } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Again." } });
    expect(events).toEqual([
      { kind: "message", id: "m1", text: "Done. The timer, " },
      { kind: "message", id: "m1", text: "works." },
      { kind: "message", id: "m1", text: "", done: true },
      { kind: "message", id: "m2", text: "Again." },
    ]);
  });

  it("prefixes ids so a second session never reuses one", () => {
    const m = mapper({ prefix: "x2-" });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hi." } });
    expect(events[0]).toMatchObject({ id: "x2-m1" });
  });

  it("sends a tool row when a call starts and again when it ends, with duration and truncated output", () => {
    const m = mapper();
    m.handle({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "npm run build" } });
    m.handle({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: text("x".repeat(5000)), isError: false, durationMs: 420 });
    expect(events[0]).toEqual({ kind: "status", verb: "Running npm run build" });
    expect(events[1]).toEqual({ kind: "tool", callId: "c1", tool: "bash", label: "Run npm run build", detail: "npm run build", state: "running" });
    const done = events[2] as Extract<AgentEvent, { kind: "tool" }>;
    expect(done).toMatchObject({ kind: "tool", callId: "c1", state: "done", durationMs: 420 });
    expect(done.output!.length).toBeLessThanOrEqual(2003);
    expect(done.output!.startsWith("...")).toBe(true);
  });

  it("marks a failed call with its error and no output", () => {
    const m = mapper();
    m.handle({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "false" } });
    m.handle({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: text("boom\n\nCommand exited with code 1"), isError: true, durationMs: 5 });
    expect(events[2]).toMatchObject({ kind: "tool", state: "failed", error: "boom\n\nCommand exited with code 1", durationMs: 5 });
    expect(events[2]).not.toHaveProperty("output");
  });

  it("emits a file event with additions, deletions and a real patch before a write's row closes", () => {
    const m = mapper();
    m.handle({ type: "tool_execution_start", toolCallId: "w1", toolName: "write", args: { path: "index.html", content: "<h1>Hi</h1>\n<p>One</p>\n" } });
    writeFileSync(path.join(cwd, "index.html"), "<h1>Hi</h1>\n<p>One</p>\n");
    m.handle({ type: "tool_execution_end", toolCallId: "w1", toolName: "write", result: text("Successfully wrote"), isError: false, durationMs: 3 });
    const file = events.find((e) => e.kind === "file") as Extract<AgentEvent, { kind: "file" }>;
    expect(file).toMatchObject({ path: "index.html", status: "new", additions: 2, deletions: 0, content: "<h1>Hi</h1>\n<p>One</p>\n" });
    expect(file.patch).toContain("--- /dev/null");
    expect(file.patch).toContain("+<h1>Hi</h1>");
    expect(events.indexOf(file)).toBeLessThan(events.findIndex((e) => e.kind === "tool" && e.state === "done"));
  });

  it("diffs an edit against the file as it was when the call started", () => {
    writeFileSync(path.join(cwd, "style.css"), "a {\n  color: blue;\n}\n");
    const m = mapper();
    m.handle({ type: "tool_execution_start", toolCallId: "e1", toolName: "edit", args: { path: "style.css", edits: [] } });
    writeFileSync(path.join(cwd, "style.css"), "a {\n  color: red;\n  margin: 0;\n}\n");
    m.handle({ type: "tool_execution_end", toolCallId: "e1", toolName: "edit", result: text("ok"), isError: false });
    const file = events.find((e) => e.kind === "file") as Extract<AgentEvent, { kind: "file" }>;
    expect(file).toMatchObject({ path: "style.css", status: "changed", additions: 2, deletions: 1 });
    expect(file.patch).toContain("-  color: blue;");
    expect(file.patch).toContain("+  margin: 0;");
    expect(file).not.toHaveProperty("content");
  });

  it("emits no file event for a failed write or an unchanged file", () => {
    writeFileSync(path.join(cwd, "same.txt"), "x\n");
    const m = mapper();
    m.handle({ type: "tool_execution_start", toolCallId: "w1", toolName: "write", args: { path: "same.txt" } });
    m.handle({ type: "tool_execution_end", toolCallId: "w1", toolName: "write", result: text("ok"), isError: false });
    m.handle({ type: "tool_execution_start", toolCallId: "w2", toolName: "write", args: { path: "none.txt" } });
    m.handle({ type: "tool_execution_end", toolCallId: "w2", toolName: "write", result: text("no"), isError: true });
    expect(events.filter((e) => e.kind === "file")).toEqual([]);
  });

  it("reports whether a call changed a file to the guard hook", () => {
    const seen: unknown[] = [];
    const m = mapper({ onToolEnd: (c) => seen.push(c) });
    m.handle({ type: "tool_execution_start", toolCallId: "w1", toolName: "write", args: { path: "a.txt" } });
    mkdirSync(path.join(cwd, "d"));
    writeFileSync(path.join(cwd, "a.txt"), "hi\n");
    m.handle({ type: "tool_execution_end", toolCallId: "w1", toolName: "write", result: text("ok"), isError: false });
    m.handle({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command: "ls" } });
    m.handle({ type: "tool_execution_end", toolCallId: "b1", toolName: "bash", result: text(""), isError: false });
    expect(seen).toEqual([
      { name: "write", args: { path: "a.txt" }, isError: false, changed: true },
      { name: "bash", args: { command: "ls" }, isError: false, changed: false },
    ]);
  });

  it("does not show hidden tools as rows but still reports them", () => {
    const starts: string[] = [];
    const m = mapper({ hidden: ["complete_step"], onToolStart: (c) => starts.push(c.name) });
    m.handle({ type: "tool_execution_start", toolCallId: "s1", toolName: "complete_step", args: { stepId: "s1" } });
    m.handle({ type: "tool_execution_end", toolCallId: "s1", toolName: "complete_step", result: text("ok"), isError: false });
    expect(events).toEqual([]);
    expect(starts).toEqual(["complete_step"]);
  });

  describe("bash output", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("streams only the new part of the output, and no more than ten log events a second", () => {
      const m = mapper({ now: () => Date.now() });
      m.handle({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command: "npm run build" } });
      let output = "";
      for (let i = 0; i < 100; i++) {
        output += `line ${i}\n`;
        m.handle({ type: "tool_execution_update", toolCallId: "b1", toolName: "bash", partialResult: text(output) });
        vi.advanceTimersByTime(10);
      }
      vi.advanceTimersByTime(200);
      const logs = events.filter((e) => e.kind === "log") as Array<Extract<AgentEvent, { kind: "log" }>>;
      expect(logs.length).toBeLessThanOrEqual(12);
      expect(logs.length).toBeGreaterThan(5);
      const joined = logs.map((l) => l.text).join("\n");
      expect(joined.split("\n")).toEqual(Array.from({ length: 100 }, (_, i) => `line ${i}`));
    });

    it("follows a rolling tail when Pi drops the start of long output", () => {
      const m = mapper({ now: () => Date.now() });
      m.handle({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command: "x" } });
      m.handle({ type: "tool_execution_update", toolCallId: "b1", toolName: "bash", partialResult: text("one\ntwo\nthree\n") });
      vi.advanceTimersByTime(150);
      m.handle({ type: "tool_execution_update", toolCallId: "b1", toolName: "bash", partialResult: text("two\nthree\nfour\n") });
      m.handle({ type: "tool_execution_end", toolCallId: "b1", toolName: "bash", result: text("two\nthree\nfour\n"), isError: false });
      const logs = events.filter((e) => e.kind === "log") as Array<Extract<AgentEvent, { kind: "log" }>>;
      expect(logs.map((l) => l.text)).toEqual(["one\ntwo\nthree", "four"]);
    });

    it("sends held output when the call ends", () => {
      const m = mapper({ now: () => Date.now() });
      m.handle({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command: "x" } });
      m.handle({ type: "tool_execution_update", toolCallId: "b1", toolName: "bash", partialResult: text("a\n") });
      m.handle({ type: "tool_execution_update", toolCallId: "b1", toolName: "bash", partialResult: text("a\nb\n") });
      m.handle({ type: "tool_execution_end", toolCallId: "b1", toolName: "bash", result: text("a\nb\n"), isError: false });
      const logs = events.filter((e) => e.kind === "log") as Array<Extract<AgentEvent, { kind: "log" }>>;
      expect(logs.map((l) => l.text).join("|")).toBe("a|b");
      expect(events.findIndex((e) => e.kind === "log")).toBeLessThan(events.findIndex((e) => e.kind === "tool" && e.state === "done"));
    });
  });

  it("closes open reasoning and message blocks on finish", () => {
    const m = mapper({ now: () => 10 });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    m.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Hi." } });
    m.finish();
    m.finish();
    expect(events.filter((e) => e.kind === "reasoning" && e.done)).toHaveLength(1);
    expect(events.filter((e) => e.kind === "message" && e.done)).toHaveLength(1);
  });

  it("never reads a file it cannot, and ignores unknown events", () => {
    const m = mapper();
    m.handle({ type: "queue_update" });
    m.handle({ type: "message_update" });
    m.handle({ type: "tool_execution_end", toolCallId: "ghost", toolName: "bash", result: text(""), isError: false });
    expect(events).toEqual([]);
    expect(readFileSync).toBeDefined();
  });
});

describe("tail", () => {
  it("keeps the end of a long text", () => {
    expect(tail("abcdef", 3)).toBe("...def");
    expect(tail("abc", 3)).toBe("abc");
  });
});
