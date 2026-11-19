import { describe, expect, it } from "vitest";
import type { AgentEvent, StoredAgentEvent } from "./events";
import {
  applyEvent,
  applyStoredEvent,
  EMPTY_RUN_VIEW,
  elapsedMs,
  foldStoredEvents,
  MAX_LOG_LINES,
  readGroupLabel,
  readGroupState,
  statusText,
  type ReadGroupItem,
  type RunView,
  type ToolItem,
} from "./run-view";
import { SAMPLE_RUN, SAMPLE_RUN_DURATION_MS } from "./sample-run";

function fold(events: AgentEvent[], start: RunView = EMPTY_RUN_VIEW, at?: number): RunView {
  return events.reduce((v, e) => applyEvent(v, e, at), start);
}

const read = (callId: string, state: "running" | "done" | "failed" = "done"): AgentEvent => ({
  kind: "tool",
  callId,
  tool: "read",
  label: `Read ${callId}`,
  detail: `${callId}.ts`,
  state,
});

describe("applyEvent", () => {
  it("never changes the view it was given", () => {
    const before = fold([{ kind: "status", verb: "Planning" }]);
    const snapshot = JSON.stringify(before);
    applyEvent(before, { kind: "message", id: "m", text: "hi" });
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("starts running on the first event and records the start time", () => {
    const view = applyEvent(EMPTY_RUN_VIEW, { kind: "status", verb: "Planning" }, 1000);
    expect(view.status).toBe("running");
    expect(view.terminal).toBeNull();
    expect(view.verb).toBe("Planning");
    expect(view.startedAt).toBe(1000);
    expect(view.eventCount).toBe(1);
  });

  describe("plan", () => {
    const plan: AgentEvent = { kind: "plan", summary: "Two steps", steps: [{ id: "a", title: "One" }, { id: "b", title: "Two" }] };

    it("starts every step pending with no progress", () => {
      const view = fold([plan]);
      expect(view.plan?.steps.map((s) => s.state)).toEqual(["pending", "pending"]);
      expect(view.plan?.progress).toBe(0);
      expect(view.plan?.summary).toBe("Two steps");
    });
    it("moves steps and reports progress as a fraction", () => {
      const view = fold([plan, { kind: "step", stepId: "a", state: "active" }, { kind: "step", stepId: "a", state: "done" }, { kind: "step", stepId: "b", state: "active" }]);
      expect(view.plan?.steps.map((s) => s.state)).toEqual(["done", "active"]);
      expect(view.plan?.progress).toBe(0.5);
    });
    it("keeps at most one step active", () => {
      const view = fold([plan, { kind: "step", stepId: "a", state: "active" }, { kind: "step", stepId: "b", state: "active" }]);
      expect(view.plan?.steps.map((s) => s.state)).toEqual(["pending", "active"]);
    });
    it("keeps step states when the plan is sent again", () => {
      const view = fold([plan, { kind: "step", stepId: "a", state: "done" }, { ...plan, steps: [...(plan as { steps: { id: string; title: string }[] }).steps, { id: "c", title: "Three" }] }]);
      expect(view.plan?.steps.map((s) => s.state)).toEqual(["done", "pending", "pending"]);
    });
    it("ignores a step for an unknown id or before any plan", () => {
      expect(fold([{ kind: "step", stepId: "x", state: "done" }]).plan).toBeNull();
      expect(fold([plan, { kind: "step", stepId: "x", state: "done" }]).plan?.doneCount).toBe(0);
    });
  });

  describe("reasoning and messages", () => {
    it("appends chunks with the same id and closes on done", () => {
      const view = fold(
        [
          { kind: "reasoning", id: "r", text: "Think " },
          { kind: "reasoning", id: "r", text: "more", done: true, ms: 4200 },
        ],
        EMPTY_RUN_VIEW,
      );
      expect(view.timeline).toEqual([{ type: "reasoning", id: "r", text: "Think more", done: true, ms: 4200, startedAt: undefined }]);
    });
    it("works out the thinking time from event times when the runner sent none", () => {
      let view = applyEvent(EMPTY_RUN_VIEW, { kind: "reasoning", id: "r", text: "a" }, 1000);
      view = applyEvent(view, { kind: "reasoning", id: "r", text: "b", done: true }, 13_000);
      expect(view.timeline[0]).toMatchObject({ done: true, ms: 12_000, startedAt: 1000 });
    });
    it("appends streamed message text", () => {
      const view = fold([
        { kind: "message", id: "m", text: "Hello " },
        { kind: "message", id: "m", text: "there", done: true },
        { kind: "message", id: "n", text: "Second" },
      ]);
      expect(view.timeline).toMatchObject([
        { type: "message", text: "Hello there", done: true },
        { type: "message", text: "Second", done: false },
      ]);
    });
  });

  describe("tools", () => {
    it("updates one row in place by call id", () => {
      let view = applyEvent(EMPTY_RUN_VIEW, { kind: "tool", callId: "c", tool: "bash", label: "Run", detail: "ls", state: "running" }, 1000);
      view = applyEvent(view, { kind: "tool", callId: "c", tool: "bash", label: "Run", state: "done", output: "a" }, 1450);
      expect(view.timeline).toHaveLength(1);
      expect(view.timeline[0]).toMatchObject({ type: "tool", state: "done", detail: "ls", durationMs: 450, output: "a" });
    });
    it("prefers the duration the runner reports", () => {
      const view = fold([
        { kind: "tool", callId: "c", tool: "bash", label: "Run", state: "running" },
        { kind: "tool", callId: "c", tool: "bash", label: "Run", state: "done", durationMs: 90 },
      ]);
      expect(view.timeline[0]).toMatchObject({ durationMs: 90 });
    });
    it("keeps the error of a failed call", () => {
      const view = fold([{ kind: "tool", callId: "c", tool: "bash", label: "Run", state: "failed", error: "exit 2" }]);
      expect(view.timeline[0]).toMatchObject({ state: "failed", error: "exit 2" });
    });
  });

  describe("grouped reads", () => {
    it("leaves a single read as a row", () => {
      expect(fold([read("a")]).timeline).toMatchObject([{ type: "tool" }]);
    });
    it("groups consecutive reads into one entry, in order", () => {
      const view = fold([read("a"), read("b"), read("c")]);
      expect(view.timeline).toHaveLength(1);
      const group = view.timeline[0] as ReadGroupItem;
      expect(group.type).toBe("reads");
      expect(group.calls.map((c) => c.id)).toEqual(["a", "b", "c"]);
    });
    it("does not group reads that something else separates", () => {
      const view = fold([read("a"), { kind: "tool", callId: "w", tool: "write", label: "Write", state: "done" }, read("b")]);
      expect(view.timeline.map((e) => e.type)).toEqual(["tool", "tool", "tool"]);
    });
    it("updates a read inside a group", () => {
      const view = fold([read("a", "running"), read("b", "running"), read("a", "done")]);
      const group = view.timeline[0] as ReadGroupItem;
      expect(group.calls.map((c) => c.state)).toEqual(["done", "running"]);
      expect(readGroupLabel(group)).toBe("Reading 2 files");
      expect(readGroupState(group)).toBe("running");
    });
    it("labels a finished group and reports a failed read", () => {
      const done = fold([read("a"), read("b"), read("c")]).timeline[0] as ReadGroupItem;
      expect(readGroupLabel(done)).toBe("Read 3 files");
      expect(readGroupState(done)).toBe("done");
      const failed: ReadGroupItem = { ...done, calls: [...done.calls.slice(1), { ...(done.calls[0] as ToolItem), state: "failed" }] };
      expect(readGroupState(failed)).toBe("failed");
    });
  });

  describe("files", () => {
    const open: AgentEvent = { kind: "tool", callId: "w", tool: "write", label: "Create App.tsx", detail: "src/App.tsx", state: "running" };

    it("attaches a file to the write row for its path", () => {
      const view = fold([open, { kind: "file", path: "src/App.tsx", status: "new", additions: 3, deletions: 0, content: "a\nb\nc" }]);
      expect(view.timeline).toHaveLength(1);
      expect((view.timeline[0] as ToolItem).file).toMatchObject({ path: "src/App.tsx", additions: 3 });
      expect(view.files).toHaveLength(1);
      expect(view.totals).toEqual({ additions: 3, deletions: 0 });
    });
    it("replaces the diff when the same write streams again, without double counting", () => {
      const view = fold([
        open,
        { kind: "file", path: "src/App.tsx", status: "new", additions: 1, deletions: 0, content: "a" },
        { kind: "file", path: "src/App.tsx", status: "new", additions: 3, deletions: 0, content: "a\nb\nc" },
      ]);
      expect(view.files).toHaveLength(1);
      expect(view.totals).toEqual({ additions: 3, deletions: 0 });
      expect((view.timeline[0] as ToolItem).file?.content).toBe("a\nb\nc");
    });
    it("adds the counts of a later edit and keeps the file new", () => {
      const view = fold([
        open,
        { kind: "file", path: "src/App.tsx", status: "new", additions: 10, deletions: 0, content: "x" },
        { kind: "tool", callId: "e", tool: "edit", label: "Edit App.tsx", detail: "src/App.tsx", state: "running" },
        { kind: "file", path: "src/App.tsx", status: "changed", additions: 4, deletions: 2, patch: "@@ -1 +1 @@\n-a\n+b" },
      ]);
      expect(view.files).toHaveLength(1);
      expect(view.files[0]).toMatchObject({ status: "new", additions: 14, deletions: 2 });
      expect(view.totals).toEqual({ additions: 14, deletions: 2 });
      expect(view.timeline).toHaveLength(2);
    });
    it("shows a file no tool row claims as its own entry", () => {
      const view = fold([{ kind: "file", path: "a.ts", status: "new", additions: 1, deletions: 0, content: "x" }]);
      expect(view.timeline).toMatchObject([{ type: "file", file: { path: "a.ts" } }]);
    });
  });

  it("keeps the newest log lines up to the cap", () => {
    const view = fold(Array.from({ length: MAX_LOG_LINES + 20 }, (_, i): AgentEvent => ({ kind: "log", stream: "stdout", text: String(i) })));
    expect(view.logs).toHaveLength(MAX_LOG_LINES);
    expect(view.logs[view.logs.length - 1].text).toBe(String(MAX_LOG_LINES + 19));
  });

  it("counts reloads and keeps the latest preview url", () => {
    const view = fold([
      { kind: "preview", url: "https://a.example" },
      { kind: "preview", url: "https://a.example", reload: true },
      { kind: "preview", url: "https://b.example", reload: true },
    ]);
    expect(view.preview).toEqual({ url: "https://b.example", reloads: 2 });
  });

  it("keeps the latest artifact of each name, in order of arrival", () => {
    const view = fold([
      { kind: "artifact", type: "gif", name: "demo.gif", label: "Demo", bytes: 10, width: 800, height: 500 },
      { kind: "artifact", type: "readme", name: "readme.md", text: "first" },
      { kind: "artifact", type: "readme", name: "readme.md", text: "second" },
    ]);
    expect(view.artifacts).toEqual([
      { type: "gif", name: "demo.gif", label: "Demo", bytes: 10, width: 800, height: 500, text: undefined },
      { type: "readme", name: "readme.md", label: undefined, text: "second", bytes: undefined, width: undefined, height: undefined },
    ]);
  });

  it("collects screenshots", () => {
    const view = fold([{ kind: "screenshot", url: "https://a.example/1.png", width: 390, height: 844 }]);
    expect(view.screenshots).toEqual([{ url: "https://a.example/1.png", width: 390, height: 844 }]);
  });

  describe("how a run ends", () => {
    it("done: closes open text, finishes the active step and records the result and end time", () => {
      let view = applyEvent(EMPTY_RUN_VIEW, { kind: "plan", steps: [{ id: "a", title: "One" }] }, 1000);
      view = applyEvent(view, { kind: "step", stepId: "a", state: "active" }, 1000);
      view = applyEvent(view, { kind: "reasoning", id: "r", text: "x" }, 2000);
      view = applyEvent(view, { kind: "status", verb: "Working" }, 2000);
      view = applyEvent(view, { kind: "done", liveUrl: "https://live.example", summary: "Built it" }, 5000);
      expect(view.status).toBe("done");
      expect(view.terminal).toBe("done");
      expect(view.verb).toBeNull();
      expect(view.plan?.steps[0].state).toBe("done");
      expect(view.plan?.progress).toBe(1);
      expect(view.timeline[0]).toMatchObject({ done: true, ms: 3000 });
      expect(view.result).toEqual({ liveUrl: "https://live.example", repoUrl: undefined, summary: "Built it" });
      expect(elapsedMs(view, 99_999)).toBe(4000);
      expect(statusText(view)).toBe("Done");
    });
    it("error: marks the active step failed and keeps the message", () => {
      const view = fold([
        { kind: "plan", steps: [{ id: "a", title: "One" }] },
        { kind: "step", stepId: "a", state: "active" },
        { kind: "error", message: "The build kept failing.", retryable: true },
      ]);
      expect(view.terminal).toBe("error");
      expect(view.error).toEqual({ message: "The build kept failing.", retryable: true });
      expect(view.plan?.steps[0].state).toBe("failed");
      expect(statusText(view)).toBe("Stopped");
    });
    it("needs_input: waits with the question, and an answer resumes the run", () => {
      let view = fold([{ kind: "needs_input", question: "Which color?" }]);
      expect(view.terminal).toBe("needs_input");
      expect(view.question).toBe("Which color?");
      expect(statusText(view)).toBe("Waiting for you");
      view = applyEvent(view, { kind: "status", verb: "Styling" });
      expect(view.status).toBe("running");
      expect(view.terminal).toBeNull();
      expect(view.question).toBeNull();
    });
    it("a finished run stays finished when a late event arrives", () => {
      const view = fold([{ kind: "done" }, { kind: "log", stream: "stdout", text: "late" }]);
      expect(view.status).toBe("done");
    });
  });
});

describe("elapsedMs and statusText", () => {
  it("counts up to now while running and is zero before the first event", () => {
    expect(elapsedMs(EMPTY_RUN_VIEW, 5000)).toBe(0);
    const view = applyEvent(EMPTY_RUN_VIEW, { kind: "status", verb: "Planning" }, 1000);
    expect(elapsedMs(view, 4500)).toBe(3500);
  });
  it("shows the verb, with fallbacks", () => {
    expect(statusText(EMPTY_RUN_VIEW)).toBe("Starting");
    expect(statusText(fold([{ kind: "log", stream: "stdout", text: "x" }]))).toBe("Working");
    expect(statusText(fold([{ kind: "status", verb: "Writing App.tsx" }]))).toBe("Writing App.tsx");
  });
});

describe("stored events", () => {
  it("reads the time from the stored event", () => {
    const stored: StoredAgentEvent = { seq: 1, at: "2026-11-18T12:00:00.000Z", event: { kind: "status", verb: "Planning" } };
    expect(applyStoredEvent(EMPTY_RUN_VIEW, stored).startedAt).toBe(Date.parse("2026-11-18T12:00:00.000Z"));
  });
  it("folds a whole stream to the same view as applying one by one", () => {
    const events: StoredAgentEvent[] = SAMPLE_RUN.slice(0, 20).map((e, i) => ({ seq: i, at: new Date(Date.UTC(2026, 10, 18, 12, 0, 0) + e.at).toISOString(), event: e.event }));
    const stepwise = events.reduce(applyStoredEvent, EMPTY_RUN_VIEW);
    expect(foldStoredEvents(events)).toEqual(stepwise);
  });
});

describe("the sample run", () => {
  const view = SAMPLE_RUN.reduce((v, e) => applyEvent(v, e.event, e.at), EMPTY_RUN_VIEW);

  it("is ordered in time and ends with done", () => {
    const times = SAMPLE_RUN.map((e) => e.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(SAMPLE_RUN[SAMPLE_RUN.length - 1].event.kind).toBe("done");
    expect(SAMPLE_RUN_DURATION_MS).toBe(times[times.length - 1]);
  });
  it("finishes every plan step and has a live preview", () => {
    expect(view.status).toBe("done");
    expect(view.plan?.progress).toBe(1);
    expect(view.preview.url).toBeTruthy();
    expect(view.preview.reloads).toBe(1);
  });
  it("shows grouped reads, a failed tool, streamed files and closed reasoning", () => {
    expect(view.timeline.some((e) => e.type === "reads" && e.calls.length === 3)).toBe(true);
    expect(view.timeline.some((e) => e.type === "tool" && e.state === "failed")).toBe(true);
    expect(view.files.map((f) => f.path).sort()).toEqual(["package.json", "src/App.tsx", "src/roasts.ts", "src/styles.css"]);
    expect(view.timeline.filter((e) => e.type === "reasoning").every((e) => e.type === "reasoning" && e.done && e.ms)).toBe(true);
  });
  it("never leaves a tool running", () => {
    const tools = view.timeline.flatMap((e) => (e.type === "tool" ? [e] : e.type === "reads" ? e.calls : []));
    expect(tools.every((t) => t.state !== "running")).toBe(true);
  });
});
