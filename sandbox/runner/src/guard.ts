export type GuardTrip =
  | { kind: "repeat"; summary: string }
  | { kind: "idle"; summary: string }
  | { kind: "steps"; summary: string }
  | { kind: "time"; summary: string };

export type GuardOptions = {
  /** Tool calls allowed in all, rescue included. */
  maxSteps: number;
  /** Wall clock allowed from `start`. */
  maxMs: number;
  now?: () => number;
  /** The same tool with the same arguments this many times in a row is a loop. */
  repeatLimit?: number;
  /** This many tool calls with no file written or edited is a loop. */
  idleLimit?: number;
};

export type RecordedCall = { name: string; args: string; isError: boolean };

/** A key for a tool call: its name and its arguments with the keys in a fixed order. */
export function callSignature(name: string, args: unknown): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, stable(v)]),
      );
    }
    return value;
  };
  return `${name}:${JSON.stringify(stable(args ?? {}))}`;
}

/**
 * Watches a run's tool calls (docs/agents.md section 3). It trips on a hard cap (steps or minutes) or on a loop: the same
 * call three times in a row, or fifteen calls with no file changed. A loop gets one handoff to the rescue model, a cap
 * does not. The steps count is shared by the main loop and the rescue.
 */
export class LoopGuard {
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly repeatLimit: number;
  private readonly idleLimit: number;
  private steps = 0;
  private idle = 0;
  private readonly recent: string[] = [];
  readonly calls: RecordedCall[] = [];

  constructor(private readonly o: GuardOptions) {
    this.now = o.now ?? Date.now;
    this.startedAt = this.now();
    this.repeatLimit = o.repeatLimit ?? 3;
    this.idleLimit = o.idleLimit ?? 15;
  }

  get stepCount(): number {
    return this.steps;
  }

  get maxSteps(): number {
    return this.o.maxSteps;
  }

  /** Milliseconds left of the time cap, never below zero. */
  remainingMs(): number {
    return Math.max(0, this.o.maxMs - (this.now() - this.startedAt));
  }

  /** Lowers the step cap, for the short rescue session. */
  capStepsAt(steps: number): void {
    this.o.maxSteps = Math.min(this.o.maxSteps, steps);
  }

  /** Records a finished tool call. `changed` is true when it wrote or edited a file. */
  record(name: string, args: unknown, isError: boolean, changed: boolean): void {
    this.steps += 1;
    this.idle = changed ? 0 : this.idle + 1;
    const signature = callSignature(name, args);
    this.recent.push(signature);
    if (this.recent.length > this.repeatLimit) this.recent.shift();
    this.calls.push({ name, args: signature.slice(name.length + 1), isError });
    if (this.calls.length > 40) this.calls.shift();
  }

  /** Forgets the loop state after a handoff, so the rescue starts clean. The step and time budget carries over. */
  resetLoop(): void {
    this.idle = 0;
    this.recent.length = 0;
  }

  check(): GuardTrip | null {
    if (this.steps >= this.o.maxSteps) return { kind: "steps", summary: `The run used all ${this.o.maxSteps} of its steps.` };
    if (this.now() - this.startedAt >= this.o.maxMs) return { kind: "time", summary: `The run used all ${Math.round(this.o.maxMs / 60000)} of its minutes.` };
    if (this.recent.length >= this.repeatLimit && this.recent.every((s) => s === this.recent[0])) {
      return { kind: "repeat", summary: `The same call was made ${this.repeatLimit} times in a row: ${this.recent[0].slice(0, 200)}` };
    }
    if (this.idle >= this.idleLimit) return { kind: "idle", summary: `${this.idleLimit} calls went by without a file changing.` };
    return null;
  }
}
