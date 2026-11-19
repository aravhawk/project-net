import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import { EventSender, MAX_BATCH_BYTES } from "./sender";

type Call = { url: string; auth: string | null; events: AgentEvent[] };

function stub(statuses: Array<number | "network"> = []) {
  const calls: Call[] = [];
  const queue = [...statuses];
  const fetchStub = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const next = queue.shift() ?? 204;
    if (next === "network") throw new Error("socket hang up");
    const headers = new Headers(init?.headers);
    if (next < 300) calls.push({ url: String(url), auth: headers.get("authorization"), events: JSON.parse(String(init?.body)).events });
    return new Response(null, { status: next });
  }) as unknown as typeof fetch;
  return { fetchStub, calls };
}

const status = (verb: string): AgentEvent => ({ kind: "status", verb });
const logs: string[] = [];
const sender = (fetchStub: typeof fetch, extra: Partial<ConstructorParameters<typeof EventSender>[0]> = {}) =>
  new EventSender({ proxyUrl: "https://proxy.test/", token: "tok", fetch: fetchStub, intervalMs: 250, retryDelayMs: 10, maxDelayMs: 40, sleep: async () => undefined, log: (l) => logs.push(l), ...extra });

beforeEach(() => {
  logs.length = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("EventSender", () => {
  it("posts to <proxyUrl>/events with the run token, batched every 250 ms", async () => {
    const { fetchStub, calls } = stub();
    const s = sender(fetchStub);
    s.push(status("a"));
    s.push(status("b"));
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(249);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://proxy.test/events", auth: "Bearer tok" });
    expect(calls[0].events).toEqual([status("a"), status("b")]);
    await s.flush();
  });

  it("sends at most 50 events a call, in order", async () => {
    const { fetchStub, calls } = stub();
    const s = sender(fetchStub);
    for (let i = 0; i < 120; i++) s.push(status(`v${i}`));
    await s.flush();
    expect(calls.map((c) => c.events.length)).toEqual([50, 50, 20]);
    expect(calls.flatMap((c) => c.events)).toEqual(Array.from({ length: 120 }, (_, i) => status(`v${i}`)));
  });

  it("keeps a call under 256 KB", async () => {
    const { fetchStub, calls } = stub();
    const s = sender(fetchStub);
    const big = "x".repeat(60 * 1024);
    for (let i = 0; i < 10; i++) s.push({ kind: "tool", callId: `c${i}`, tool: "bash", label: "x", state: "done", output: big });
    await s.flush();
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) expect(Buffer.byteLength(JSON.stringify({ events: call.events }))).toBeLessThanOrEqual(MAX_BATCH_BYTES + 1024);
    expect(calls.flatMap((c) => c.events)).toHaveLength(10);
  });

  it("retries a 5xx, a 429 and a network error before sending anything later, so order holds", async () => {
    const { fetchStub, calls } = stub([503, "network", 429]);
    const s = sender(fetchStub);
    s.push(status("first"));
    await vi.advanceTimersByTimeAsync(300);
    s.push(status("second"));
    await s.flush();
    expect(calls.flatMap((c) => c.events)).toEqual([status("first"), status("second")]);
    expect(s.dropped).toBe(0);
    expect(fetchStub).toHaveBeenCalledTimes(4 + (calls.length > 1 ? 1 : 0));
    expect(logs.some((l) => l.includes("retrying"))).toBe(true);
  });

  it("backs off with a growing delay", async () => {
    const delays: number[] = [];
    const { fetchStub } = stub([500, 500, 500, 500, 500]);
    const s = sender(fetchStub, { retryDelayMs: 100, maxDelayMs: 350, sleep: async (ms) => void delays.push(ms) });
    s.push(status("a"));
    await s.flush();
    expect(delays).toEqual([100, 200, 350, 350, 350]);
  });

  it("drops a batch the proxy refuses for good and goes on with the next", async () => {
    const { fetchStub, calls } = stub([400]);
    const s = sender(fetchStub);
    s.push(status("bad"));
    await vi.advanceTimersByTimeAsync(300);
    s.push(status("good"));
    await s.flush();
    expect(calls.flatMap((c) => c.events)).toEqual([status("good")]);
    expect(s.dropped).toBe(1);
    expect(logs.some((l) => l.includes("400"))).toBe(true);
  });

  it("gives up on a batch after the give up time instead of hanging the run", async () => {
    let now = 0;
    const { fetchStub } = stub(Array(50).fill("network"));
    const s = sender(fetchStub, { giveUpAfterMs: 1000, now: () => now, sleep: async (ms) => void (now += ms * 10) });
    s.push(status("a"));
    await s.flush();
    expect(s.dropped).toBe(1);
    expect(logs.some((l) => l.includes("dropped 1 events"))).toBe(true);
  });

  it("splits a batch the proxy calls too large", async () => {
    const { fetchStub, calls } = stub([413]);
    const s = sender(fetchStub);
    for (let i = 0; i < 4; i++) s.push(status(`v${i}`));
    await s.flush();
    expect(calls.map((c) => c.events.length)).toEqual([2, 2]);
  });

  it("joins text chunks of one block and consecutive log lines while they wait", async () => {
    const { fetchStub, calls } = stub();
    const s = sender(fetchStub);
    s.push({ kind: "message", id: "m1", text: "Hello " });
    s.push({ kind: "message", id: "m1", text: "there." });
    s.push({ kind: "reasoning", id: "r1", text: "a" });
    s.push({ kind: "reasoning", id: "r1", text: "b", done: true, ms: 40 });
    s.push({ kind: "log", stream: "stdout", text: "one" });
    s.push({ kind: "log", stream: "stdout", text: "two" });
    s.push({ kind: "log", stream: "stderr", text: "three" });
    s.push({ kind: "message", id: "m2", text: "Next." });
    await s.flush();
    expect(calls[0].events).toEqual([
      { kind: "message", id: "m1", text: "Hello there." },
      { kind: "reasoning", id: "r1", text: "ab", done: true, ms: 40 },
      { kind: "log", stream: "stdout", text: "onetwo" },
      { kind: "log", stream: "stderr", text: "three" },
      { kind: "message", id: "m2", text: "Next." },
    ]);
  });

  it("does not join across a closed block or across other events", async () => {
    const { fetchStub, calls } = stub();
    const s = sender(fetchStub);
    s.push({ kind: "message", id: "m1", text: "a", done: true });
    s.push({ kind: "message", id: "m1", text: "b" });
    s.push({ kind: "status", verb: "x" });
    s.push({ kind: "message", id: "m1", text: "c" });
    await s.flush();
    expect(calls[0].events).toHaveLength(4);
  });

  it("flush sends everything at once without waiting for the timer, and can be called again", async () => {
    const { fetchStub, calls } = stub();
    const s = sender(fetchStub);
    s.push({ kind: "done", summary: "ok" });
    await s.flush();
    expect(calls).toHaveLength(1);
    await s.flush();
    expect(calls).toHaveLength(1);
    s.push(status("later"));
    await s.flush();
    expect(calls).toHaveLength(2);
  });

  it("tolerates every call failing: push and flush never throw", async () => {
    const fetchStub = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const s = sender(fetchStub, { giveUpAfterMs: 0 });
    s.push(status("a"));
    await expect(s.flush()).resolves.toBeUndefined();
    expect(s.dropped).toBe(1);
  });
});
