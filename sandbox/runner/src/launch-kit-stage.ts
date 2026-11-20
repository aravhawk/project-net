import type { AgentEvent } from "../../../lib/agents/events";
import type { LoopGuard } from "./guard";
import { AgentLoop, type LoopPrompts, type LoopRole } from "./loop";
import type { CreateSession } from "./session";

export type StageOptions = {
  stepId: string;
  title: string;
  role: LoopRole;
  prompts: LoopPrompts;
  createSession: CreateSession;
  emit: (event: AgentEvent) => void;
  /** The repository: the session's working directory, which is where its file changes are measured. */
  repoDir: string;
  guard: LoopGuard;
  rescueBudget: { used: boolean };
  now?: () => number;
};

/**
 * One Pi session of a Launch Kit run: the same loop Ship It builds with (event mapping, the guard's caps and loop
 * detection, the one rescue for the whole run, 402 handling), with prompts for this stage. The plan's step events belong to
 * the run, so the loop's own are dropped, and so are file events for `.pn/`, the agent's scratch folder. Throws a `RunFailure`.
 * `after` runs with the loop before it closes, to check the result and ask for a change.
 */
export async function runPiStage(o: StageOptions, after?: (loop: AgentLoop) => Promise<void>): Promise<string> {
  const emit = (event: AgentEvent) => {
    if (event.kind === "step") return;
    if (event.kind === "file" && event.path.startsWith(".pn/")) return;
    o.emit(event);
  };
  o.guard.resetLoop();
  const loop = new AgentLoop({
    mode: "build",
    initialRole: o.role,
    request: o.title,
    steps: [{ id: o.stepId, title: o.title }],
    createSession: o.createSession,
    emit,
    cwd: o.repoDir,
    guard: o.guard,
    now: o.now,
    prompts: o.prompts,
    rescueBudget: o.rescueBudget,
    shortRescue: false,
    idPrefix: `${o.stepId}-`,
  });
  try {
    await loop.start();
    await after?.(loop);
    return loop.finalText;
  } finally {
    await loop.dispose();
  }
}
