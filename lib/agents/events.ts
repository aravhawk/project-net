/**
 * The event model of an agent run. One shape serves the runner inside the sandbox (which posts events), the
 * `agent_events` table (which stores them), the SSE route (which replays them) and the run page (which folds them into
 * a view with `lib/agents/run-view.ts`). Keep it free of imports so client components can use it.
 */

export const TOOL_KINDS = ["bash", "read", "write", "edit", "search", "install", "preview", "screenshot", "git"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export const ARTIFACT_TYPES = ["readme", "gif", "cover", "chart", "posts", "portfolio"] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export type PlanStep = { id: string; title: string };

export type AgentEvent =
  /** The numbered checklist, sent once after planning (and again if the plan changes). */
  | { kind: "plan"; summary?: string; steps: PlanStep[] }
  /** Moves a plan step between pending, active, done and failed. At most one step is active. */
  | { kind: "step"; stepId: string; state: "active" | "done" | "failed" }
  /** The short verb phrase shown with the shimmer ("Planning", "Writing App.tsx"). Latest one wins. */
  | { kind: "status"; verb: string }
  /** A reasoning summary. `done` closes the block; `ms` is the time the model spent thinking. */
  | { kind: "reasoning"; id: string; text: string; done?: boolean; ms?: number }
  /** A tool call. Sent when it starts (state "running") and again when it ends, with the same `callId`. */
  | {
      kind: "tool";
      callId: string;
      tool: ToolKind;
      label: string;
      /** The file path, command or URL, shown in mono. */
      detail?: string;
      state: "running" | "done" | "failed";
      durationMs?: number;
      /** The error, shown when a failed row is expanded. */
      error?: string;
      /** Output, shown when a done row is expanded. Truncated by the runner. */
      output?: string;
    }
  /** A file written or edited. `patch` is a unified diff of the change, `content` the full file for a new one. */
  | { kind: "file"; path: string; status: "new" | "changed"; additions: number; deletions: number; patch?: string; content?: string }
  /** A line of build output. */
  | { kind: "log"; stream: "stdout" | "stderr"; text: string }
  /** The dev server answers: the preview frame can load `url`. `reload` is true after an edit. */
  | { kind: "preview"; url: string; reload?: boolean }
  | { kind: "screenshot"; url: string; width?: number; height?: number }
  /**
   * A finished piece of work a Launch Kit run hands the member. `readme` and `posts` carry their text (`posts` is JSON:
   * `{ pn, x, linkedin }`); `gif`, `cover` and `chart` are files the runner already uploaded to the member-apps Worker's
   * `/_artifact/<slug>/<name>`, so `name` is the file name there. A Portfolio run sends one `portfolio` artifact whose `text` is
   * the draft JSON (lib/agents/portfolio.ts). A later artifact with the same `name` replaces the earlier one.
   */
  | { kind: "artifact"; type: ArtifactType; name: string; label?: string; text?: string; bytes?: number; width?: number; height?: number }
  /** Streamed assistant text. Chunks with the same `id` append. */
  | { kind: "message"; id: string; text: string; done?: boolean }
  /** The agent needs the member to answer before it can continue. */
  | { kind: "needs_input"; question: string }
  | { kind: "done"; liveUrl?: string; repoUrl?: string; summary?: string }
  | { kind: "error"; message: string; retryable?: boolean };

export type AgentEventKind = AgentEvent["kind"];

export const EVENT_KINDS: readonly AgentEventKind[] = [
  "plan",
  "step",
  "status",
  "reasoning",
  "tool",
  "file",
  "log",
  "preview",
  "screenshot",
  "artifact",
  "message",
  "needs_input",
  "done",
  "error",
];

/** An event as stored and streamed: the payload plus its position in the run. */
export type StoredAgentEvent = { seq: number; at: string; event: AgentEvent };
