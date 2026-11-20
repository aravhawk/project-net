import type { AgentEvent } from "../events";

/** An event at its offset from the start of the recording. Array order is the `seq` order the app will store. */
export type TimedEvent = { atMs: number; event: AgentEvent };

/**
 * What the LLM proxy reports after one model call (docs/agents-protocol.md, POST /usage). `usagePct` is a percent of the
 * whole POOL, as in `agent_requests`, not of a member's share.
 */
export type ReplayUsage = {
  role: string;
  model: string;
  usagePct: number;
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number };
};

export type TimedUsage = { atMs: number; usage: ReplayUsage };

export type ReplayRecording = {
  id: string;
  prompt: string;
  events: TimedEvent[];
  usage: TimedUsage[];
  /** Real files the sandbox gets when the replay reaches `filesAtMs`, keyed by path relative to `appDir`. */
  files: Record<string, string>;
  filesAtMs: number;
  appDir: string;
};

/** Replaced with the run id in `preview`, `screenshot` and `done` URLs when the fake replays a recording. */
export const RUN_ID_PLACEHOLDER = "{runId}";
