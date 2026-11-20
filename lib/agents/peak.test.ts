import { describe, expect, it } from "vitest";
import { isPeak, nextOffPeak, nextPeak } from "./peak";

const utc = (s: string) => new Date(s + "Z");

describe("peak hours", () => {
  it("matches 7 to 10 PM Central Standard Time on a Sunday to Thursday evening", () => {
    // Sunday 2026-11-15, 7 PM CST is Monday 01:00 UTC.
    expect(isPeak(utc("2026-11-16T01:00:00"))).toBe(true);
    expect(isPeak(utc("2026-11-16T03:59:00"))).toBe(true);
    expect(isPeak(utc("2026-11-16T04:00:00"))).toBe(false);
    expect(isPeak(utc("2026-11-16T00:59:00"))).toBe(false);
  });

  it("matches midnight to 4 AM Central Standard Time on weekday mornings", () => {
    // Tuesday 2026-11-17 midnight CST is 06:00 UTC.
    expect(isPeak(utc("2026-11-17T06:00:00"))).toBe(true);
    expect(isPeak(utc("2026-11-17T09:59:00"))).toBe(true);
    expect(isPeak(utc("2026-11-17T10:00:00"))).toBe(false);
  });

  it("is off-peak on Saturday and Sunday UTC", () => {
    expect(isPeak(utc("2026-11-21T02:00:00"))).toBe(false);
    expect(isPeak(utc("2026-11-22T07:00:00"))).toBe(false);
  });

  it("is off-peak in the middle of the day", () => {
    expect(isPeak(utc("2026-11-18T15:00:00"))).toBe(false);
  });

  it("finds the end of the current window", () => {
    expect(nextOffPeak(utc("2026-11-17T02:30:00")).toISOString()).toBe("2026-11-17T04:00:00.000Z");
    expect(nextOffPeak(utc("2026-11-17T07:00:00")).toISOString()).toBe("2026-11-17T10:00:00.000Z");
    const off = utc("2026-11-17T12:00:00");
    expect(nextOffPeak(off)).toEqual(off);
  });

  it("finds the next window, skipping the weekend", () => {
    expect(nextPeak(utc("2026-11-18T12:00:00")).toISOString()).toBe("2026-11-19T01:00:00.000Z");
    expect(nextPeak(utc("2026-11-20T12:00:00")).toISOString()).toBe("2026-11-23T01:00:00.000Z");
    expect(nextPeak(utc("2026-11-17T04:30:00")).toISOString()).toBe("2026-11-17T06:00:00.000Z");
  });
});
