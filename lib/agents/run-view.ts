/**
 * Folds the stream of AgentEvent values (lib/agents/events.ts) into the view a run page draws. Pure and incremental:
 * `applyEvent(view, event)` returns a new view and never changes the old one, so the same reducer replays stored
 * events on load and takes one event at a time from the SSE stream. No React, no clock: callers pass the time an
 * event happened (the stored event's `at`), and a view built without times simply has no durations to show.
 */
import type { AgentEvent, ArtifactType, PlanStep, StoredAgentEvent, ToolKind } from "./events";

export type StepState = "pending" | "active" | "done" | "failed";
export type PlanStepView = PlanStep & { state: StepState };
export type PlanView = {
  summary?: string;
  steps: PlanStepView[];
  doneCount: number;
  /** Finished steps over all steps, 0 to 1. */
  progress: number;
};

export type FileChange = {
  path: string;
  status: "new" | "changed";
  additions: number;
  deletions: number;
  patch?: string;
  content?: string;
};

export type ToolItem = {
  type: "tool";
  id: string;
  tool: ToolKind;
  label: string;
  detail?: string;
  state: "running" | "done" | "failed";
  durationMs?: number;
  error?: string;
  output?: string;
  startedAt?: number;
  /** The file this write or edit produced, once its file event has arrived. */
  file?: FileChange;
};

/** Two or more consecutive reads, shown as one row ("Read 6 files"). */
export type ReadGroupItem = { type: "reads"; id: string; calls: ToolItem[] };
export type ReasoningItem = { type: "reasoning"; id: string; text: string; done: boolean; ms?: number; startedAt?: number };
export type MessageItem = { type: "message"; id: string; text: string; done: boolean };
/** A file event no write or edit row claimed. */
export type FileItem = { type: "file"; id: string; file: FileChange };

export type TimelineEntry = ReasoningItem | ToolItem | ReadGroupItem | MessageItem | FileItem;

export type LogLine = { stream: "stdout" | "stderr"; text: string };
export type ScreenshotView = { url: string; width?: number; height?: number };

/** A finished piece of Launch Kit work. The latest artifact of a name replaces the earlier one. */
export type ArtifactView = { type: ArtifactType; name: string; label?: string; text?: string; bytes?: number; width?: number; height?: number };

export type RunStatus = "idle" | "running" | "needs_input" | "done" | "error";
export type RunTerminal = "done" | "error" | "needs_input";

export type RunView = {
  status: RunStatus;
  /** Set when the run ended or is waiting on the member: done, error or needs_input. Null while it works. */
  terminal: RunTerminal | null;
  /** The status verb shown with the shimmer. Null before the first one and after the run ends. */
  verb: string | null;
  plan: PlanView | null;
  timeline: TimelineEntry[];
  files: FileChange[];
  totals: { additions: number; deletions: number };
  preview: { url: string | null; reloads: number };
  screenshots: ScreenshotView[];
  artifacts: ArtifactView[];
  logs: LogLine[];
  question: string | null;
  result: { liveUrl?: string; repoUrl?: string; summary?: string } | null;
  error: { message: string; retryable: boolean } | null;
  startedAt: number | null;
  endedAt: number | null;
  eventCount: number;
};

export const MAX_LOG_LINES = 400;

export const EMPTY_RUN_VIEW: RunView = {
  status: "idle",
  terminal: null,
  verb: null,
  plan: null,
  timeline: [],
  files: [],
  totals: { additions: 0, deletions: 0 },
  preview: { url: null, reloads: 0 },
  screenshots: [],
  artifacts: [],
  logs: [],
  question: null,
  result: null,
  error: null,
  startedAt: null,
  endedAt: null,
  eventCount: 0,
};

function makePlan(steps: PlanStepView[], summary?: string): PlanView {
  const doneCount = steps.filter((s) => s.state === "done").length;
  return { summary, steps, doneCount, progress: steps.length ? doneCount / steps.length : 0 };
}

function withTotals(files: FileChange[]): { additions: number; deletions: number } {
  return files.reduce((t, f) => ({ additions: t.additions + f.additions, deletions: t.deletions + f.deletions }), { additions: 0, deletions: 0 });
}

/** Where a tool call sits in the timeline: at the top level, or inside a read group. */
function findTool(timeline: TimelineEntry[], callId: string): { index: number; inner: number } | null {
  for (let i = timeline.length - 1; i >= 0; i--) {
    const entry = timeline[i];
    if (entry.type === "tool" && entry.id === callId) return { index: i, inner: -1 };
    if (entry.type === "reads") {
      const inner = entry.calls.findIndex((c) => c.id === callId);
      if (inner >= 0) return { index: i, inner };
    }
  }
  return null;
}

function replaceTool(timeline: TimelineEntry[], at: { index: number; inner: number }, tool: ToolItem): TimelineEntry[] {
  const next = timeline.slice();
  const entry = next[at.index];
  if (at.inner < 0 || entry.type !== "reads") {
    next[at.index] = tool;
    return next;
  }
  const calls = entry.calls.slice();
  calls[at.inner] = tool;
  next[at.index] = { ...entry, calls };
  return next;
}

function applyTool(view: RunView, event: Extract<AgentEvent, { kind: "tool" }>, at?: number): RunView {
  const found = findTool(view.timeline, event.callId);
  const previous = found ? (found.inner < 0 ? (view.timeline[found.index] as ToolItem) : (view.timeline[found.index] as ReadGroupItem).calls[found.inner]) : null;
  const startedAt = previous?.startedAt ?? at;
  const durationMs =
    event.durationMs ?? (event.state !== "running" && startedAt !== undefined && at !== undefined ? Math.max(0, at - startedAt) : previous?.durationMs);
  const tool: ToolItem = {
    type: "tool",
    id: event.callId,
    tool: event.tool,
    label: event.label,
    detail: event.detail ?? previous?.detail,
    state: event.state,
    durationMs,
    error: event.error ?? previous?.error,
    output: event.output ?? previous?.output,
    startedAt,
    file: previous?.file,
  };
  if (found) return { ...view, timeline: replaceTool(view.timeline, found, tool) };

  const last = view.timeline[view.timeline.length - 1];
  if (tool.tool === "read" && last?.type === "reads") {
    const grouped: ReadGroupItem = { ...last, calls: [...last.calls, tool] };
    return { ...view, timeline: [...view.timeline.slice(0, -1), grouped] };
  }
  if (tool.tool === "read" && last?.type === "tool" && last.tool === "read") {
    const grouped: ReadGroupItem = { type: "reads", id: last.id, calls: [last, tool] };
    return { ...view, timeline: [...view.timeline.slice(0, -1), grouped] };
  }
  return { ...view, timeline: [...view.timeline, tool] };
}

function applyFile(view: RunView, event: Extract<AgentEvent, { kind: "file" }>): RunView {
  const change: FileChange = {
    path: event.path,
    status: event.status,
    additions: event.additions,
    deletions: event.deletions,
    patch: event.patch,
    content: event.content,
  };

  let timeline = view.timeline;
  let previousForCall: FileChange | null = null;
  const claimed = findClaimingTool(timeline, event.path);
  if (claimed) {
    previousForCall = claimed.tool.file ?? null;
    timeline = replaceTool(timeline, claimed.at, { ...claimed.tool, file: change });
  } else {
    const last = timeline[timeline.length - 1];
    if (last?.type === "file" && last.file.path === event.path) {
      previousForCall = last.file;
      timeline = [...timeline.slice(0, -1), { ...last, file: change }];
    } else {
      timeline = [...timeline, { type: "file", id: `file:${event.path}:${timeline.length}`, file: change }];
    }
  }

  const index = view.files.findIndex((f) => f.path === event.path);
  const files = view.files.slice();
  if (index < 0) {
    files.push(change);
  } else {
    const existing = files[index];
    files[index] = {
      ...change,
      status: existing.status === "new" ? "new" : change.status,
      additions: existing.additions - (previousForCall?.additions ?? 0) + change.additions,
      deletions: existing.deletions - (previousForCall?.deletions ?? 0) + change.deletions,
    };
  }
  return { ...view, timeline, files, totals: withTotals(files) };
}

/** The write or edit row whose detail is this path: the one still open, or the one already showing this path's file. */
function findClaimingTool(timeline: TimelineEntry[], path: string): { at: { index: number; inner: number }; tool: ToolItem } | null {
  for (let i = timeline.length - 1; i >= Math.max(0, timeline.length - 8); i--) {
    const entry = timeline[i];
    if (entry.type === "tool" && (entry.tool === "write" || entry.tool === "edit") && entry.detail === path && (!entry.file || entry.file.path === path)) {
      return { at: { index: i, inner: -1 }, tool: entry };
    }
  }
  return null;
}

function upsertText<T extends ReasoningItem | MessageItem>(timeline: TimelineEntry[], type: T["type"], id: string, make: (prev: T | null) => T): TimelineEntry[] {
  for (let i = timeline.length - 1; i >= 0; i--) {
    const entry = timeline[i];
    if (entry.type === type && entry.id === id) {
      const next = timeline.slice();
      next[i] = make(entry as T);
      return next;
    }
  }
  return [...timeline, make(null)];
}

function closeOpenText(timeline: TimelineEntry[], at?: number): TimelineEntry[] {
  return timeline.map((entry) => {
    if (entry.type === "reasoning" && !entry.done) {
      const ms = entry.ms ?? (entry.startedAt !== undefined && at !== undefined ? Math.max(0, at - entry.startedAt) : undefined);
      return { ...entry, done: true, ms };
    }
    if (entry.type === "message" && !entry.done) return { ...entry, done: true };
    return entry;
  });
}

/**
 * Applies one event. `at` is when it happened, in epoch milliseconds (a stored event's `at`); it feeds the run clock,
 * reasoning times and tool durations the runner did not report. Events after the run ended (a member answering a
 * question, a retry) move a waiting run back to running; a finished run stays finished.
 */
export function applyEvent(view: RunView, event: AgentEvent, at?: number): RunView {
  const next: RunView = {
    ...view,
    eventCount: view.eventCount + 1,
    startedAt: view.startedAt ?? at ?? null,
    status: view.status === "idle" || view.status === "needs_input" ? "running" : view.status,
    terminal: view.terminal === "needs_input" ? null : view.terminal,
    question: view.status === "needs_input" ? null : view.question,
  };

  switch (event.kind) {
    case "plan": {
      const before = new Map((view.plan?.steps ?? []).map((s) => [s.id, s.state]));
      const steps = event.steps.map((s) => ({ ...s, state: before.get(s.id) ?? "pending" }) as PlanStepView);
      return { ...next, plan: makePlan(steps, event.summary) };
    }
    case "step": {
      if (!view.plan || !view.plan.steps.some((s) => s.id === event.stepId)) return next;
      const steps = view.plan.steps.map((s) => {
        if (s.id === event.stepId) return { ...s, state: event.state };
        if (event.state === "active" && s.state === "active") return { ...s, state: "pending" as const };
        return s;
      });
      return { ...next, plan: makePlan(steps, view.plan.summary) };
    }
    case "status":
      return { ...next, verb: event.verb };
    case "reasoning": {
      const timeline = upsertText<ReasoningItem>(next.timeline, "reasoning", event.id, (prev) => {
        const startedAt = prev?.startedAt ?? at;
        const done = event.done ?? prev?.done ?? false;
        const ms = event.ms ?? prev?.ms ?? (done && startedAt !== undefined && at !== undefined ? Math.max(0, at - startedAt) : undefined);
        return { type: "reasoning", id: event.id, text: (prev?.text ?? "") + event.text, done, ms, startedAt };
      });
      return { ...next, timeline };
    }
    case "tool":
      return applyTool(next, event, at);
    case "file":
      return applyFile(next, event);
    case "log": {
      const logs = [...view.logs, { stream: event.stream, text: event.text }];
      return { ...next, logs: logs.length > MAX_LOG_LINES ? logs.slice(-MAX_LOG_LINES) : logs };
    }
    case "preview":
      return { ...next, preview: { url: event.url, reloads: view.preview.reloads + (event.reload ? 1 : 0) } };
    case "screenshot":
      return { ...next, screenshots: [...view.screenshots, { url: event.url, width: event.width, height: event.height }] };
    case "artifact": {
      const artifact: ArtifactView = { type: event.type, name: event.name, label: event.label, text: event.text, bytes: event.bytes, width: event.width, height: event.height };
      return { ...next, artifacts: [...view.artifacts.filter((a) => a.name !== event.name), artifact] };
    }
    case "message": {
      const timeline = upsertText<MessageItem>(next.timeline, "message", event.id, (prev) => ({
        type: "message",
        id: event.id,
        text: (prev?.text ?? "") + event.text,
        done: event.done ?? prev?.done ?? false,
      }));
      return { ...next, timeline };
    }
    case "needs_input":
      return { ...next, status: "needs_input", terminal: "needs_input", question: event.question, verb: null, timeline: closeOpenText(next.timeline, at) };
    case "done": {
      const plan = view.plan && makePlan(view.plan.steps.map((s) => (s.state === "active" ? { ...s, state: "done" as const } : s)), view.plan.summary);
      return {
        ...next,
        status: "done",
        terminal: "done",
        verb: null,
        plan,
        result: { liveUrl: event.liveUrl, repoUrl: event.repoUrl, summary: event.summary },
        endedAt: at ?? null,
        timeline: closeOpenText(next.timeline, at),
      };
    }
    case "error": {
      const plan = view.plan && makePlan(view.plan.steps.map((s) => (s.state === "active" ? { ...s, state: "failed" as const } : s)), view.plan.summary);
      return {
        ...next,
        status: "error",
        terminal: "error",
        verb: null,
        plan,
        error: { message: event.message, retryable: event.retryable ?? false },
        endedAt: at ?? null,
        timeline: closeOpenText(next.timeline, at),
      };
    }
  }
}

/** Applies a stored event, reading its time from `at` (an ISO string). */
export function applyStoredEvent(view: RunView, stored: StoredAgentEvent): RunView {
  const at = Date.parse(stored.at);
  return applyEvent(view, stored.event, Number.isNaN(at) ? undefined : at);
}

/** Folds a whole stored stream, for a page load that replays a run. */
export function foldStoredEvents(events: readonly StoredAgentEvent[], from: RunView = EMPTY_RUN_VIEW): RunView {
  return events.reduce(applyStoredEvent, from);
}

/** Run time so far, or the final run time once it ended. Zero when the view has no start time. */
export function elapsedMs(view: RunView, now: number): number {
  if (view.startedAt === null) return 0;
  return Math.max(0, (view.endedAt ?? now) - view.startedAt);
}

/** True while the run is still working: not finished, not failed, not waiting on the member, and has begun. */
export function isRunning(view: RunView): boolean {
  return view.status === "running";
}

/** The line shown beside the run's status glyph. */
export function statusText(view: RunView): string {
  if (view.status === "done") return "Done";
  if (view.status === "error") return "Stopped";
  if (view.status === "needs_input") return "Waiting for you";
  if (view.status === "idle") return "Starting";
  return view.verb ?? "Working";
}

/** "Read 6 files", or "Reading 6 files" while one of them is still running. */
export function readGroupLabel(group: ReadGroupItem): string {
  const running = group.calls.some((c) => c.state === "running");
  return `${running ? "Reading" : "Read"} ${group.calls.length} files`;
}

/** The state of a group: failed if any read failed, running while any is, otherwise done. */
export function readGroupState(group: ReadGroupItem): ToolItem["state"] {
  if (group.calls.some((c) => c.state === "failed")) return "failed";
  return group.calls.some((c) => c.state === "running") ? "running" : "done";
}
