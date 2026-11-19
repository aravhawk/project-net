import type { AgentEvent } from "../../../lib/agents/events";

export const MAX_EVENTS_PER_BATCH = 50;
/** The proxy accepts 256 KB; stay under it so a batch never needs a second try for size. */
export const MAX_BATCH_BYTES = 240 * 1024;

export type EventSenderOptions = {
  /** The LLM proxy origin. Events go to `<proxyUrl>/events`. */
  proxyUrl: string;
  token: string;
  fetch?: typeof fetch;
  /** Time events wait to be batched. */
  intervalMs?: number;
  /** First retry delay. It doubles up to `maxDelayMs`. */
  retryDelayMs?: number;
  maxDelayMs?: number;
  /** A batch that still fails after this long is dropped, so a dead proxy cannot hold the run forever. */
  giveUpAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const size = (event: AgentEvent) => Buffer.byteLength(JSON.stringify(event));

/** Joins an event to the one before it when both continue the same text block or the same stream of output. */
function merge(previous: AgentEvent | undefined, next: AgentEvent): AgentEvent | null {
  if (!previous || previous.kind !== next.kind) return null;
  if (next.kind === "reasoning" && previous.kind === "reasoning" && previous.id === next.id && !previous.done) {
    return { ...next, text: previous.text + next.text, ms: next.ms ?? previous.ms };
  }
  if (next.kind === "message" && previous.kind === "message" && previous.id === next.id && !previous.done) {
    return { ...next, text: previous.text + next.text };
  }
  if (next.kind === "log" && previous.kind === "log" && previous.stream === next.stream) {
    return { ...next, text: previous.text + next.text };
  }
  return null;
}

/**
 * Sends the run's events to the proxy in order. Events are batched every `intervalMs`, at most 50 and about 240 KB a call,
 * and a failed call (a 5xx, a 429 or a network error) is retried with a growing delay before anything after it is sent, so
 * order never changes. Text chunks of one block and consecutive log lines are joined while they wait, which keeps the
 * stored event count down. A batch the proxy refuses for good (a 4xx) is dropped and logged, and so is one that has failed
 * for `giveUpAfterMs`: the run goes on either way, because losing progress is better than losing the app.
 */
export class EventSender {
  private queue: AgentEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pump: Promise<void> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly o: Required<Omit<EventSenderOptions, "fetch" | "proxyUrl" | "token">>;
  readonly sent: AgentEvent[] = [];
  dropped = 0;

  constructor(private readonly options: EventSenderOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.o = {
      intervalMs: options.intervalMs ?? 250,
      retryDelayMs: options.retryDelayMs ?? 500,
      maxDelayMs: options.maxDelayMs ?? 5000,
      giveUpAfterMs: options.giveUpAfterMs ?? 120_000,
      sleep: options.sleep ?? defaultSleep,
      now: options.now ?? Date.now,
      log: options.log ?? ((line) => process.stderr.write(`${line}\n`)),
    };
  }

  push(event: AgentEvent): void {
    const joined = merge(this.queue[this.queue.length - 1], event);
    if (joined) this.queue[this.queue.length - 1] = joined;
    else this.queue.push(event);
    if (this.timer || this.pump) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start();
    }, this.o.intervalMs);
  }

  private start() {
    this.pump ??= this.drain().finally(() => {
      this.pump = null;
      if (this.queue.length > 0 && !this.timer) this.start();
    });
  }

  private takeBatch(): AgentEvent[] {
    const batch: AgentEvent[] = [];
    let bytes = 0;
    while (this.queue.length > 0 && batch.length < MAX_EVENTS_PER_BATCH) {
      const next = size(this.queue[0]);
      if (batch.length > 0 && bytes + next > MAX_BATCH_BYTES) break;
      bytes += next;
      batch.push(this.queue.shift()!);
    }
    return batch;
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.takeBatch();
      await this.deliver(batch);
    }
  }

  private async deliver(batch: AgentEvent[]): Promise<void> {
    const startedAt = this.o.now();
    let delay = this.o.retryDelayMs;
    for (;;) {
      const outcome = await this.post(batch);
      if (outcome === "ok") {
        this.sent.push(...batch);
        return;
      }
      if (outcome === "too_large" && batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        await this.deliver(batch.slice(0, half));
        await this.deliver(batch.slice(half));
        return;
      }
      if (outcome === "refused" || outcome === "too_large" || this.o.now() - startedAt >= this.o.giveUpAfterMs) {
        this.dropped += batch.length;
        this.o.log(`pn-runner: dropped ${batch.length} events (${outcome})`);
        return;
      }
      await this.o.sleep(delay);
      delay = Math.min(delay * 2, this.o.maxDelayMs);
    }
  }

  private async post(batch: AgentEvent[]): Promise<"ok" | "retry" | "refused" | "too_large"> {
    try {
      const res = await this.fetchImpl(`${this.options.proxyUrl.replace(/\/+$/, "")}/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.options.token}`, "content-type": "application/json" },
        body: JSON.stringify({ events: batch }),
      });
      await res.arrayBuffer().catch(() => undefined);
      if (res.ok) return "ok";
      if (res.status === 413) return "too_large";
      if (res.status === 429 || res.status >= 500) {
        this.o.log(`pn-runner: events endpoint answered ${res.status}, retrying`);
        return "retry";
      }
      this.o.log(`pn-runner: events endpoint refused a batch with ${res.status}`);
      return "refused";
    } catch (err) {
      this.o.log(`pn-runner: events endpoint unreachable (${err instanceof Error ? err.message : String(err)}), retrying`);
      return "retry";
    }
  }

  /**
   * Sends everything queued, then resolves. A dead proxy cannot hold it past `timeoutMs` (when given) or past the give up
   * time of the batch being sent.
   */
  async flush(timeoutMs?: number): Promise<void> {
    if (timeoutMs === undefined) return this.drainAll();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.o.log(`pn-runner: gave up sending ${this.queue.length} queued events`);
        resolve();
      }, timeoutMs);
    });
    await Promise.race([this.drainAll(), expired]);
    clearTimeout(timer);
  }

  private async drainAll(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.queue.length > 0 || this.pump) {
      if (this.pump) await this.pump;
      else this.start();
    }
  }
}
