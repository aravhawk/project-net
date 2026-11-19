import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import { LogBatcher } from "./log-batcher";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("LogBatcher", () => {
  it("sends at most ten log events a second and loses nothing", () => {
    const events: AgentEvent[] = [];
    const batcher = new LogBatcher({ emit: (e) => events.push(e), now: () => Date.now() });
    for (let i = 0; i < 300; i++) {
      batcher.add(`line ${i}\n`);
      vi.advanceTimersByTime(5);
    }
    batcher.flush();
    const perSecond = events.length / 1.5;
    expect(perSecond).toBeLessThanOrEqual(11);
    expect(events.map((e) => (e as { text: string }).text).join("\n").split("\n")).toEqual(Array.from({ length: 300 }, (_, i) => `line ${i}`));
  });

  it("sends a quiet line at once and a held line after the interval", () => {
    const events: AgentEvent[] = [];
    const batcher = new LogBatcher({ emit: (e) => events.push(e), now: () => Date.now() });
    batcher.add("first\n");
    expect(events).toHaveLength(1);
    batcher.add("second\n");
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(events).toHaveLength(2);
  });

  it("flushes what is held when the key changes, so two commands never mix, and skips blank output", () => {
    const events: AgentEvent[] = [];
    const batcher = new LogBatcher({ emit: (e) => events.push(e), now: () => Date.now() });
    batcher.add("a\n", "one");
    batcher.add("b\n", "one");
    batcher.add("c\n", "two");
    batcher.add("\n\n", "two");
    batcher.flush();
    expect(events.map((e) => (e as { text: string }).text)).toEqual(["a", "b", "c"]);
  });
});
