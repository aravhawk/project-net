import type { AgentEvent } from "../../../lib/agents/events";

export type LogBatcherOptions = {
  emit: (event: AgentEvent) => void;
  now?: () => number;
  /** At most one log event per this many milliseconds; text that arrives sooner waits and goes out in the next one. */
  intervalMs?: number;
};

/** Sends build output as log events, at most ten a second (the rest is joined and sent late, never lost). */
export class LogBatcher {
  private pending = "";
  private key: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly intervalMs: number;

  constructor(private readonly o: LogBatcherOptions) {
    this.now = o.now ?? Date.now;
    this.intervalMs = o.intervalMs ?? 100;
  }

  /** Adds output. A new `key` (another command) sends what the last one left first, so output never mixes. */
  add(text: string, key = ""): void {
    if (this.key !== null && this.key !== key) this.flush();
    this.key = key;
    this.pending += text;
    const wait = this.last + this.intervalMs - this.now();
    if (wait <= 0) return this.flush();
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const text = this.pending.replace(/\r/g, "").replace(/\n+$/, "");
    this.pending = "";
    this.key = null;
    if (!text.trim()) return;
    this.last = this.now();
    this.o.emit({ kind: "log", stream: "stdout", text });
  }
}
