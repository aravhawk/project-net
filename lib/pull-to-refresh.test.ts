import { describe, expect, it } from "vitest";
import { PULL_MAX, PULL_THRESHOLD, bumpRefreshEpoch, getRefreshEpoch, isInsideScrolledArea, pullDistance, subscribeRefreshEpoch, type ScrollerLike } from "./pull-to-refresh";

describe("pullDistance", () => {
  it("is zero until the finger moves down", () => {
    expect(pullDistance(0)).toBe(0);
    expect(pullDistance(-40)).toBe(0);
  });

  it("grows with the finger but never reaches the maximum", () => {
    let last = 0;
    for (const dy of [10, 40, 80, 160, 400, 4000]) {
      const d = pullDistance(dy);
      expect(d).toBeGreaterThan(last);
      expect(d).toBeLessThanOrEqual(PULL_MAX);
      last = d;
    }
  });

  it("reaches the threshold after a comfortable thumb stroke, not a flick", () => {
    expect(pullDistance(60)).toBeLessThan(PULL_THRESHOLD);
    expect(pullDistance(120)).toBeGreaterThan(PULL_THRESHOLD);
  });
});

describe("isInsideScrolledArea", () => {
  const el = (over: Partial<ScrollerLike>, parentElement: ScrollerLike | null = null): ScrollerLike => ({ scrollTop: 0, scrollHeight: 100, clientHeight: 100, parentElement, ...over });
  const style = (map: Map<ScrollerLike, string>) => (e: ScrollerLike) => map.get(e) ?? "visible";

  it("is false when nothing above the touch is scrolled", () => {
    const page = el({});
    const row = el({}, page);
    expect(isInsideScrolledArea(row, style(new Map()))).toBe(false);
  });

  it("is true inside a scrollable ancestor that is scrolled down", () => {
    const modal = el({ scrollHeight: 600, scrollTop: 80 });
    const field = el({}, modal);
    expect(isInsideScrolledArea(field, style(new Map([[modal, "auto"]])))).toBe(true);
  });

  it("ignores a scroller that sits at its top or cannot scroll", () => {
    const atTop = el({ scrollHeight: 600, scrollTop: 0 });
    const fits = el({ scrollTop: 30 });
    expect(isInsideScrolledArea(el({}, atTop), style(new Map([[atTop, "auto"]])))).toBe(false);
    expect(isInsideScrolledArea(el({}, fits), style(new Map([[fits, "auto"]])))).toBe(false);
  });

  it("ignores a scrolled box that does not clip its overflow", () => {
    const box = el({ scrollHeight: 600, scrollTop: 80 });
    expect(isInsideScrolledArea(el({}, box), style(new Map([[box, "visible"]])))).toBe(false);
  });
});

describe("refresh epoch", () => {
  it("counts completed refreshes and tells subscribers, so loaded pages can be dropped when the cursor did not change", () => {
    const before = getRefreshEpoch();
    let calls = 0;
    const off = subscribeRefreshEpoch(() => calls++);
    bumpRefreshEpoch();
    expect(getRefreshEpoch()).toBe(before + 1);
    expect(calls).toBe(1);
    off();
    bumpRefreshEpoch();
    expect(calls).toBe(1);
    expect(getRefreshEpoch()).toBe(before + 2);
  });
});
