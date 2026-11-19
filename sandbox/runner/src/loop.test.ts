import { describe, expect, it } from "vitest";
import type { AgentEvent, PlanStep } from "../../../lib/agents/events";
import { RunFailure } from "./failure";
import { LoopGuard } from "./guard";
import { AgentLoop, RESCUE_STEPS, StepTracker } from "./loop";
import type { PiEventLike } from "./event-map";
import type { CreateSession, SessionRequest } from "./session";

const steps: PlanStep[] = [
  { id: "s1", title: "Set up" },
  { id: "s2", title: "Write the page" },
  { id: "s3", title: "Check" },
];

type Ctx = { emit: (e: PiEventLike) => void; text: string; aborted: () => boolean; request: SessionRequest; completeStep: (id: string) => string };
type Script = (ctx: Ctx) => Promise<{ text?: string; error?: string } | void>;

/** A session that runs a script instead of a model. The script drives Pi style events and may wait for an abort. */
function harness(scripts: Script[]) {
  const requests: SessionRequest[] = [];
  const prompts: string[] = [];
  let index = 0;
  const create: CreateSession = async (request) => {
    requests.push(request);
    const script = scripts[index++];
    const listeners = new Set<(e: PiEventLike) => void>();
    let aborted = false;
    let wake: (() => void) | null = null;
    let outcome: { text: string; error?: string } = { text: "" };
    return {
      session: {
        subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
        prompt: async (text: string) => {
          prompts.push(text);
          const result = await script({
            emit: (e) => listeners.forEach((l) => l(e)),
            text,
            aborted: () => aborted,
            request,
            completeStep: request.completeStep!,
          });
          outcome = { text: result?.text ?? "", error: result?.error };
        },
        abort: async () => {
          aborted = true;
          wake?.();
        },
      },
      lastOutcome: () => outcome,
      dispose: async () => undefined,
    } as Awaited<ReturnType<CreateSession>>;
  };
  return { create, requests, prompts };
}

const call = (ctx: Ctx, id: string, name: string, args: Record<string, unknown>, opts: { isError?: boolean } = {}) => {
  ctx.emit({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
  ctx.emit({ type: "tool_execution_end", toolCallId: id, toolName: name, result: { content: [{ type: "text", text: "ok" }] }, isError: Boolean(opts.isError), durationMs: 1 });
};

function setup(scripts: Script[], guardOptions: Partial<ConstructorParameters<typeof LoopGuard>[0]> = {}, mode: "build" | "edit" = "build") {
  const events: AgentEvent[] = [];
  const h = harness(scripts);
  const guard = new LoopGuard({ maxSteps: 120, maxMs: 60_000, ...guardOptions });
  const loop = new AgentLoop({ mode, request: "a study timer", steps, createSession: h.create, emit: (e) => events.push(e), cwd: process.cwd(), guard });
  return { loop, events, guard, ...h };
}

describe("StepTracker", () => {
  it("activates the first step, moves on when one completes, and keeps one active", () => {
    const events: AgentEvent[] = [];
    const t = new StepTracker(steps, (e) => events.push(e));
    t.begin();
    expect(t.complete("s1")).toContain("Next: s2");
    expect(t.complete("s3")).toContain("Next: s2");
    expect(t.complete("s2")).toContain("Every step is done");
    expect(events).toEqual([
      { kind: "step", stepId: "s1", state: "active" },
      { kind: "step", stepId: "s1", state: "done" },
      { kind: "step", stepId: "s2", state: "active" },
      { kind: "step", stepId: "s3", state: "done" },
      { kind: "step", stepId: "s2", state: "done" },
    ]);
  });

  it("answers an unknown id with an error the model can read, and ignores a repeat", () => {
    const events: AgentEvent[] = [];
    const t = new StepTracker(steps, (e) => events.push(e));
    t.begin();
    expect(() => t.complete("s9")).toThrow(/no step "s9".*s1, s2, s3/);
    t.complete("s1");
    t.complete("s1");
    expect(events.filter((e) => e.kind === "step" && e.state === "done")).toHaveLength(1);
  });

  it("finishes the rest and fails the active one", () => {
    const events: AgentEvent[] = [];
    const t = new StepTracker(steps, (e) => events.push(e));
    t.begin();
    t.complete("s1");
    t.finishAll();
    expect(events.slice(-2)).toEqual([
      { kind: "step", stepId: "s2", state: "done" },
      { kind: "step", stepId: "s3", state: "done" },
    ]);
    const failing: AgentEvent[] = [];
    const f = new StepTracker(steps, (e) => failing.push(e));
    f.begin();
    f.failActive();
    expect(failing[1]).toEqual({ kind: "step", stepId: "s1", state: "failed" });
  });
});

describe("AgentLoop", () => {
  it("runs the plan with the build role, the Pi tools and complete_step, and keeps the model's closing sentence", async () => {
    const { loop, events, requests, prompts } = setup([
      async (ctx) => {
        call(ctx, "c1", "write", { path: "index.html" });
        expect(ctx.completeStep("s1")).toContain("Next: s2");
        call(ctx, "c2", "bash", { command: "npm run build" });
        return { text: "Built a timer." };
      },
    ]);
    await loop.start();
    expect(requests[0]).toMatchObject({ role: "build", tools: ["bash", "read", "write", "edit"] });
    expect(requests[0].systemPrompt).toContain("s1: Set up");
    expect(requests[0].systemPrompt).toContain("complete_step");
    expect(prompts[0]).toContain("a study timer");
    expect(loop.finalText).toBe("Built a timer.");
    expect(events.filter((e) => e.kind === "step")).toEqual([
      { kind: "step", stepId: "s1", state: "active" },
      { kind: "step", stepId: "s1", state: "done" },
      { kind: "step", stepId: "s2", state: "active" },
    ]);
    expect(events.filter((e) => e.kind === "tool")).toHaveLength(4);
    expect(requests[0].systemPrompt).not.toMatch(/[\u2013\u2014]/);
  });

  it("uses the edit prompt for an edit", async () => {
    const { loop, requests, prompts } = setup([async () => ({ text: "Done." })], {}, "edit");
    await loop.start();
    expect(requests[0].systemPrompt).toContain("Make the requested change only");
    expect(prompts[0]).toContain("Make this change");
  });

  it("hands a loop to a fresh rescue session once, then carries on", async () => {
    const { loop, events, requests, prompts, guard } = setup([
      async (ctx) => {
        for (let i = 0; i < 3; i++) call(ctx, `c${i}`, "bash", { command: "npm run build" }, { isError: true });
        for (let i = 3; i < 6; i++) {
          if (ctx.aborted()) break;
          call(ctx, `c${i}`, "bash", { command: "npm run build" }, { isError: true });
        }
      },
      async (ctx) => {
        call(ctx, "r1", "write", { path: "fix.js" }, {});
        return { text: "Fixed it by rewriting the config." };
      },
    ]);
    await loop.start();
    expect(requests.map((r) => r.role)).toEqual(["build", "rescue"]);
    expect(requests[1].tools).toEqual(["bash", "read", "write", "edit"]);
    expect(prompts[1]).toContain("The same call was made 3 times in a row");
    expect(prompts[1]).toContain("a study timer");
    expect(prompts[1]).toContain("bash");
    expect(prompts[1]).toContain("(failed)");
    expect(events).toContainEqual({ kind: "status", verb: "Trying another way" });
    expect(loop.finalText).toBe("Fixed it by rewriting the config.");
    expect(guard.maxSteps).toBeLessThanOrEqual(3 + RESCUE_STEPS + 3);
    expect(loop.canRescue).toBe(false);
  });

  it("stops with a plain error when the rescue loops too", async () => {
    const looping: Script = async (ctx) => {
      for (let i = 0; i < 4; i++) if (!ctx.aborted()) call(ctx, `c${i}`, "bash", { command: "same" });
    };
    const { loop, requests } = setup([looping, looping]);
    const failure = await loop.start().catch((e) => e);
    expect(failure).toBeInstanceOf(RunFailure);
    expect(failure.message).toMatch(/got stuck/);
    expect(failure.message).toMatch(/nothing was published/);
    expect(failure.retryable).toBe(true);
    expect(requests.map((r) => r.role)).toEqual(["build", "rescue"]);
  });

  it("detects fifteen calls with no file change", async () => {
    const { loop, requests } = setup([
      async (ctx) => {
        for (let i = 0; i < 20; i++) if (!ctx.aborted()) call(ctx, `c${i}`, "read", { path: `f${i}` });
      },
      async () => ({ text: "ok." }),
    ]);
    await loop.start();
    expect(requests.map((r) => r.role)).toEqual(["build", "rescue"]);
  });

  it("stops at the step cap without a rescue", async () => {
    const { loop, requests } = setup(
      [
        async (ctx) => {
          for (let i = 0; i < 10; i++) if (!ctx.aborted()) call(ctx, `c${i}`, "write", { path: `f${i}` });
        },
      ],
      { maxSteps: 4 },
    );
    const failure = await loop.start().catch((e) => e);
    expect(failure).toBeInstanceOf(RunFailure);
    expect(failure.message).toMatch(/ran out of steps/);
    expect(failure.retryable).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it("stops at the minute cap, even while the model is still thinking", async () => {
    const { loop } = setup(
      [
        async (ctx) => {
          while (!ctx.aborted()) await new Promise((r) => setTimeout(r, 5));
        },
      ],
      { maxMs: 60 },
    );
    const failure = await loop.start().catch((e) => e);
    expect(failure).toBeInstanceOf(RunFailure);
    expect(failure.message).toMatch(/ran out of time/);
  });

  it("stops with a final, plain message when the model call is refused with 402", async () => {
    const { loop } = setup([async () => ({ error: '402: {"message":"Your usage is spent.","type":"invalid_request_error"}' })]);
    const failure = await loop.start().catch((e) => e);
    expect(failure).toBeInstanceOf(RunFailure);
    expect(failure.retryable).toBe(false);
    expect(failure.message).toMatch(/usage is spent/);
    expect(failure.message).not.toMatch(/[\u2013\u2014!]/);
  });

  it("treats another model error as retryable", async () => {
    const { loop } = setup([async () => ({ error: "500: boom" })]);
    const failure = await loop.start().catch((e) => e);
    expect(failure.retryable).toBe(true);
    expect(failure.message).toMatch(/model service/);
  });

  it("sends a failed build back to the current session, and to the rescue's session after a handoff", async () => {
    let turn = 0;
    const { loop, prompts, requests } = setup([async () => ({ text: turn++ === 0 ? "Built." : "Fixed." }), async () => ({ text: "Rescued." })]);
    await loop.start();
    await loop.fixBuild("error TS2304: Cannot find name 'x'", 1);
    expect(requests).toHaveLength(1);
    expect(prompts[1]).toContain("Cannot find name");
    expect(prompts[1]).toContain("fix attempt 1 of 2");
    expect(loop.finalText).toBe("Fixed.");
    await loop.rescue("The build kept failing.", "still failing");
    expect(requests.map((r) => r.role)).toEqual(["build", "rescue"]);
  });

  it("does not count complete_step as a step", async () => {
    const { loop, guard } = setup([
      async (ctx) => {
        ctx.emit({ type: "tool_execution_start", toolCallId: "s", toolName: "complete_step", args: { stepId: "s1" } });
        ctx.emit({ type: "tool_execution_end", toolCallId: "s", toolName: "complete_step", result: {}, isError: false });
      },
    ]);
    await loop.start();
    expect(guard.stepCount).toBe(0);
  });
});
