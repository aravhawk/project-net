import { describe, expect, it } from "vitest";
import { callSignature, LoopGuard } from "./guard";

const guard = (o: Partial<ConstructorParameters<typeof LoopGuard>[0]> = {}) => new LoopGuard({ maxSteps: 120, maxMs: 20 * 60_000, ...o });

describe("callSignature", () => {
  it("ignores the order of keys", () => {
    expect(callSignature("bash", { command: "ls", timeout: 5 })).toBe(callSignature("bash", { timeout: 5, command: "ls" }));
    expect(callSignature("bash", { command: "ls" })).not.toBe(callSignature("bash", { command: "ls -la" }));
    expect(callSignature("read", { path: "a" })).not.toBe(callSignature("write", { path: "a" }));
  });
});

describe("LoopGuard", () => {
  it("trips when the same tool with the same arguments runs three times in a row", () => {
    const g = guard();
    g.record("bash", { command: "npm run build" }, true, false);
    g.record("bash", { command: "npm run build" }, true, false);
    expect(g.check()).toBeNull();
    g.record("bash", { command: "npm run build" }, true, false);
    expect(g.check()).toMatchObject({ kind: "repeat" });
  });

  it("does not trip when another call comes between the repeats", () => {
    const g = guard();
    for (const command of ["npm run build", "npm run build", "ls", "npm run build", "npm run build"]) g.record("bash", { command }, false, false);
    expect(g.check()).toBeNull();
  });

  it("trips after fifteen calls with no file changed, and a change resets the count", () => {
    const g = guard();
    for (let i = 0; i < 14; i++) g.record("read", { path: `f${i}` }, false, false);
    expect(g.check()).toBeNull();
    g.record("write", { path: "a" }, false, true);
    for (let i = 0; i < 14; i++) g.record("read", { path: `g${i}` }, false, false);
    expect(g.check()).toBeNull();
    g.record("read", { path: "last" }, false, false);
    expect(g.check()).toMatchObject({ kind: "idle" });
  });

  it("trips at the step cap, counting every call including those of a rescue", () => {
    const g = guard({ maxSteps: 5 });
    for (let i = 0; i < 4; i++) g.record("write", { path: `f${i}` }, false, true);
    expect(g.check()).toBeNull();
    g.record("write", { path: "f5" }, false, true);
    expect(g.check()).toMatchObject({ kind: "steps" });
  });

  it("trips at the minute cap", () => {
    let now = 0;
    const g = guard({ maxMs: 8 * 60_000, now: () => now });
    expect(g.check()).toBeNull();
    now = 7 * 60_000 + 59_000;
    expect(g.check()).toBeNull();
    expect(g.remainingMs()).toBe(1000);
    now = 8 * 60_000;
    expect(g.check()).toMatchObject({ kind: "time" });
    expect(g.remainingMs()).toBe(0);
  });

  it("checks a cap before a loop, since a cap is final and a loop gets a rescue", () => {
    const g = guard({ maxSteps: 3 });
    for (let i = 0; i < 3; i++) g.record("bash", { command: "same" }, false, false);
    expect(g.check()?.kind).toBe("steps");
  });

  it("starts clean after a handoff but keeps the step count, and a rescue can lower the cap", () => {
    const g = guard({ maxSteps: 40 });
    for (let i = 0; i < 3; i++) g.record("bash", { command: "same" }, true, false);
    expect(g.check()?.kind).toBe("repeat");
    g.resetLoop();
    expect(g.check()).toBeNull();
    expect(g.stepCount).toBe(3);
    g.capStepsAt(g.stepCount + 2);
    g.record("write", { path: "a" }, false, true);
    g.record("write", { path: "b" }, false, true);
    expect(g.check()?.kind).toBe("steps");
    expect(g.maxSteps).toBe(5);
  });

  it("remembers the recent calls for the rescue's briefing", () => {
    const g = guard();
    g.record("bash", { command: "npm run build" }, true, false);
    expect(g.calls[0]).toMatchObject({ name: "bash", isError: true });
    expect(g.calls[0].args).toContain("npm run build");
  });
});
