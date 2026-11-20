import type { AgentEvent, PlanStep } from "../../../lib/agents/events";
import { PiEventMapper } from "./event-map";
import { modelFailure, RunFailure, untouched } from "./failure";
import type { GuardTrip, LoopGuard } from "./guard";
import { buildFailedPrompt, buildSystemPrompt, buildUserPrompt, editSystemPrompt, rescuePrompt, rescueSystemPrompt } from "./prompts";
import type { CreateSession, SessionHandle } from "./session";

const TOOLS = ["bash", "read", "write", "edit"];
/** The rescue is a short session: it may use this many more tool calls, and no more than the run has left. */
export const RESCUE_STEPS = 30;

/** The plan as a checklist: at most one step is active, and a step the model completes moves the next one up. */
export class StepTracker {
  private readonly done = new Set<string>();
  private active: string | null = null;

  constructor(
    readonly steps: PlanStep[],
    private readonly emit: (event: AgentEvent) => void,
  ) {}

  get doneIds(): string[] {
    return this.steps.filter((s) => this.done.has(s.id)).map((s) => s.id);
  }

  private activateNext() {
    const next = this.steps.find((s) => !this.done.has(s.id));
    this.active = next?.id ?? null;
    if (next) this.emit({ kind: "step", stepId: next.id, state: "active" });
  }

  begin() {
    this.activateNext();
  }

  /** Marks a step done. Throws (so the model sees an error) for an id the plan does not have. */
  complete(stepId: string): string {
    const step = this.steps.find((s) => s.id === stepId);
    if (!step) throw new Error(`There is no step "${stepId}". The step ids are ${this.steps.map((s) => s.id).join(", ")}.`);
    if (!this.done.has(stepId)) {
      this.done.add(stepId);
      this.emit({ kind: "step", stepId, state: "done" });
      if (this.active === stepId) this.activateNext();
    }
    const next = this.steps.find((s) => !this.done.has(s.id));
    return next ? `Step ${stepId} is done. Next: ${next.id}, ${next.title}.` : `Step ${stepId} is done. Every step is done, so finish with one plain sentence.`;
  }

  /** Marks whatever is left as done, for when the work is finished and the model forgot to say so. */
  finishAll() {
    for (const step of this.steps) {
      if (this.done.has(step.id)) continue;
      this.done.add(step.id);
      this.emit({ kind: "step", stepId: step.id, state: "done" });
    }
    this.active = null;
  }

  /** Marks the active step failed, for a run that stopped. */
  failActive() {
    if (this.active) this.emit({ kind: "step", stepId: this.active, state: "failed" });
  }
}

type Live = { handle: SessionHandle; mapper: PiEventMapper; unsubscribe: () => void };

/** Prompts of a loop that is not building a Ship It app (a Launch Kit stage). Without them the loop uses the Ship It prompts. */
export type LoopPrompts = {
  system: string;
  rescueSystem: string;
  user: string;
  rescue: (input: { reason: string; recent: string[]; doneSteps: string[]; buildOutput?: string }) => string;
};

export type LoopRole = "build" | "read" | "write";

export type LoopOptions = {
  mode: "build" | "edit";
  initialRole?: LoopRole;
  request: string;
  steps: PlanStep[];
  createSession: CreateSession;
  emit: (event: AgentEvent) => void;
  cwd: string;
  guard: LoopGuard;
  now?: () => number;
  prompts?: LoopPrompts;
  /** Shared between loops of one run, so the whole run gets one rescue and not one per loop. */
  rescueBudget?: { used: boolean };
  /** True (the default) lowers the run's step cap to the rescue's short budget; a run with later work to do sets false. */
  shortRescue?: boolean;
  /** Put before the ids of this loop's messages and reasoning blocks, so two loops of one run never reuse an id. */
  idPrefix?: string;
};

/**
 * The build loop (docs/agents.md section 3): a Pi session (role `build` by default) that works through the plan, with the
 * guard watching every tool call. A loop (the same call three times, or fifteen calls with no file changed) hands the work to
 * a fresh `rescue` session, once for the whole run; a hit cap, a second loop or a model that refuses stops the run with a
 * `RunFailure` whose message is for the member. Later prompts (build fixes) go to whichever session is current.
 */
export class AgentLoop {
  readonly tracker: StepTracker;
  private live: Live | null = null;
  private readonly budget: { used: boolean };
  private stopCurrent: ((trip: GuardTrip) => void) | null = null;
  private sessions = 0;
  /** The last thing the model said, which becomes the summary of the run. */
  finalText = "";

  constructor(private readonly o: LoopOptions) {
    this.tracker = new StepTracker(o.steps, o.emit);
    this.budget = o.rescueBudget ?? { used: false };
  }

  private get rescued() {
    return this.budget.used;
  }

  private async open(role: LoopRole | "rescue", systemPrompt: string): Promise<Live> {
    const handle = await this.o.createSession({ role, systemPrompt, tools: TOOLS, completeStep: (id) => this.tracker.complete(id) });
    const mapper = new PiEventMapper({
      emit: this.o.emit,
      cwd: this.o.cwd,
      prefix: `${this.o.idPrefix ?? ""}${role === "rescue" ? "x" : "b"}${++this.sessions}-`,
      hidden: ["complete_step"],
      onToolEnd: (call) => {
        if (call.name === "complete_step") return;
        this.o.guard.record(call.name, call.args, call.isError, call.changed);
        const trip = this.o.guard.check();
        if (trip) this.stopCurrent?.(trip);
      },
    });
    const unsubscribe = handle.session.subscribe((event) => mapper.handle(event));
    return { handle, mapper, unsubscribe };
  }

  private async close(live: Live | null) {
    if (!live) return;
    live.unsubscribe();
    await live.handle.dispose();
  }

  /** Sends one prompt to a session and waits for it to settle, stopping it if the guard trips. */
  private async drive(live: Live, text: string): Promise<{ trip: GuardTrip | null; text: string }> {
    let trip: GuardTrip | null = null;
    this.stopCurrent = (t) => {
      if (trip) return;
      trip = t;
      void live.handle.session.abort();
    };
    const timer = setTimeout(() => this.stopCurrent?.({ kind: "time", summary: "The run used all of its minutes." }), this.o.guard.remainingMs());
    try {
      await live.handle.session.prompt(text);
    } catch (err) {
      if (!trip) throw modelFailure(err instanceof Error ? err.message : "", this.o.mode);
    } finally {
      clearTimeout(timer);
      this.stopCurrent = null;
      live.mapper.finish();
    }
    if (trip) return { trip, text: "" };
    const outcome = live.handle.lastOutcome();
    if (outcome.error) throw modelFailure(outcome.error, this.o.mode);
    return { trip: null, text: outcome.text };
  }

  private capFailure(trip: GuardTrip): RunFailure {
    const what = trip.kind === "time" ? "ran out of time" : "ran out of steps";
    return new RunFailure(`The build ${what} before it was finished, so ${untouched(this.o.mode)}. Try a smaller idea.`, true, "cap");
  }

  private stuckFailure(): RunFailure {
    return new RunFailure(`The build got stuck and could not get unstuck, so ${untouched(this.o.mode)}. Try describing the idea a little differently.`, true, "stuck");
  }

  private async settle(result: { trip: GuardTrip | null; text: string }, context: { buildOutput?: string }): Promise<void> {
    if (!result.trip) {
      if (result.text.trim()) this.finalText = result.text;
      return;
    }
    if (result.trip.kind === "steps" || result.trip.kind === "time") throw this.capFailure(result.trip);
    if (this.rescued) throw this.stuckFailure();
    await this.rescue(result.trip.summary, context.buildOutput);
  }

  /** Runs the first prompt: the member's request, against the plan. */
  async start(): Promise<void> {
    this.tracker.begin();
    const system = this.o.prompts?.system ?? (this.o.mode === "build" ? buildSystemPrompt(this.o.steps) : editSystemPrompt(this.o.steps));
    this.live = await this.open(this.o.initialRole ?? "build", system);
    await this.settle(await this.drive(this.live, this.o.prompts?.user ?? buildUserPrompt(this.o.mode, this.o.request)), {});
  }

  /** Sends the failed build's output back to the current session. */
  async fixBuild(output: string, attempt: number): Promise<void> {
    if (!this.live) throw new Error("The loop has not started.");
    await this.settle(await this.drive(this.live, buildFailedPrompt(output, attempt)), { buildOutput: output });
  }

  /** Sends one more prompt to the current session, for a stage that checks its result and asks for a change. */
  async followUp(text: string): Promise<void> {
    if (!this.live) throw new Error("The loop has not started.");
    await this.settle(await this.drive(this.live, text), {});
  }

  get canRescue(): boolean {
    return !this.rescued;
  }

  /** The one handoff to the rescue model: a new session told the whole situation. Throws if it gets stuck too. */
  async rescue(reason: string, buildOutput?: string): Promise<void> {
    if (this.rescued) throw this.stuckFailure();
    this.budget.used = true;
    this.o.emit({ kind: "status", verb: "Trying another way" });
    const recent = this.o.guard.calls.slice(-6).map((c) => `${c.name} ${c.args.slice(0, 120)}${c.isError ? " (failed)" : ""}`);
    this.o.guard.resetLoop();
    if (this.o.shortRescue !== false) this.o.guard.capStepsAt(this.o.guard.stepCount + RESCUE_STEPS);
    const previous = this.live;
    this.live = null;
    previous?.mapper.finish();
    await this.close(previous);
    this.live = await this.open("rescue", this.o.prompts?.rescueSystem ?? rescueSystemPrompt(this.o.steps, this.o.mode));
    const rescueInput = { reason, recent, doneSteps: this.tracker.doneIds, buildOutput };
    const prompt = this.o.prompts ? this.o.prompts.rescue(rescueInput) : rescuePrompt({ mode: this.o.mode, request: this.o.request, steps: this.o.steps, ...rescueInput });
    const result = await this.drive(this.live, prompt);
    if (result.trip) throw result.trip.kind === "time" || result.trip.kind === "steps" ? this.capFailure(result.trip) : this.stuckFailure();
    if (result.text.trim()) this.finalText = result.text;
  }

  async dispose() {
    await this.close(this.live);
    this.live = null;
  }
}
