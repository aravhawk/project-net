import { describe, expect, it } from "vitest";
import {
  formatClock,
  formatCompactTokens,
  formatDuration,
  formatPercent,
  formatPercentRange,
  formatResetDate,
  formatThought,
  formatTokens,
} from "./format";

describe("formatDuration", () => {
  it("shows milliseconds under a second and tenths under ten", () => {
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(420)).toBe("420ms");
    expect(formatDuration(1_840)).toBe("1.8s");
    expect(formatDuration(9_990)).toBe("9.9s");
  });
  it("shows whole seconds, then minutes and hours", () => {
    expect(formatDuration(12_000)).toBe("12s");
    expect(formatDuration(64_000)).toBe("1m 04s");
    expect(formatDuration(3_720_000)).toBe("1h 02m");
  });
  it("never goes negative", () => {
    expect(formatDuration(-5)).toBe("0ms");
  });
});

describe("formatThought", () => {
  it("rounds to whole seconds and never shows zero", () => {
    expect(formatThought(12_400)).toBe("Thought for 12s");
    expect(formatThought(200)).toBe("Thought for 1s");
    expect(formatThought(75_000)).toBe("Thought for 1m 15s");
  });
});

describe("formatClock", () => {
  it("counts minutes and hours", () => {
    expect(formatClock(42_000)).toBe("0:42");
    expect(formatClock(725_000)).toBe("12:05");
    expect(formatClock(3_729_000)).toBe("1:02:09");
  });
});

describe("token counts", () => {
  it("groups the full count", () => {
    expect(formatTokens(1_284_903)).toBe("1,284,903");
    expect(formatTokens(-4)).toBe("0");
  });
  it("shortens large counts", () => {
    expect(formatCompactTokens(840)).toBe("840");
    expect(formatCompactTokens(12_400)).toBe("12.4k");
    expect(formatCompactTokens(128_000)).toBe("128k");
    expect(formatCompactTokens(1_300_000)).toBe("1.3M");
  });
});

describe("percentages", () => {
  it("uses one decimal under ten", () => {
    expect(formatPercent(62.4)).toBe("62%");
    expect(formatPercent(6.44)).toBe("6.4%");
    expect(formatPercent(0)).toBe("0%");
  });
  it("formats an estimate range", () => {
    expect(formatPercentRange(3, 6)).toBe("3 to 6%");
    expect(formatPercentRange(4, 4.01)).toBe("4%");
  });
});

describe("formatResetDate", () => {
  it("is the same in every time zone", () => {
    expect(formatResetDate("2026-12-01T00:00:00Z")).toBe("Dec 1");
  });
});
