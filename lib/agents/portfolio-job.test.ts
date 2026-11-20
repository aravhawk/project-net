import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./events";
import { parseDraft, type PortfolioJob } from "./portfolio";
import { ModelError, runPortfolioJob } from "./portfolio-job";

const job: PortfolioJob = {
  format: "common_app",
  target: null,
  maxLines: 2,
  sources: [{ id: "S1", kind: "project", label: "Study timer", text: "Summary: A timer that lasts 25 minutes.", url: "/e/1" }],
};
const good = JSON.stringify({ lines: [{ text: "Built a timer that lasts 25 minutes.", sources: ["S1"] }] });
const bad = JSON.stringify({ lines: [{ text: "Built a timer used by 900 people.", sources: ["S1"] }] });

function run(answers: (string | Error)[]) {
  const events: AgentEvent[] = [];
  const complete = vi.fn(async () => {
    const next = answers.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  return { events, complete, done: runPortfolioJob(job, { complete, emit: async (e) => void events.push(...e) }) };
}

const kinds = (events: AgentEvent[]) => events.map((e) => e.kind);

describe("runPortfolioJob", () => {
  it("plans three steps, drafts once and stores the checked draft as an artifact", async () => {
    const r = run([good]);
    await r.done;
    expect(r.complete).toHaveBeenCalledTimes(1);
    const plan = r.events.find((e) => e.kind === "plan");
    expect(plan && plan.kind === "plan" && plan.steps.map((s) => s.id)).toEqual(["read", "draft", "check"]);
    const artifact = r.events.find((e) => e.kind === "artifact");
    expect(artifact && artifact.kind === "artifact" && parseDraft(artifact.text)?.lines).toEqual([{ text: "Built a timer that lasts 25 minutes.", sources: ["S1"] }]);
    expect(kinds(r.events).at(-1)).toBe("done");
  });

  it("tells the model what broke and accepts the second answer", async () => {
    const r = run([bad, good]);
    await r.done;
    expect(r.complete).toHaveBeenCalledTimes(2);
    const retry = (r.complete.mock.calls[1] as unknown as [{ role: string; content: string }[]])[0];
    expect(retry.at(-1)?.content).toContain("900");
    expect(kinds(r.events)).toContain("artifact");
    expect(kinds(r.events).at(-1)).toBe("done");
  });

  it("keeps nothing and fails with a retryable error when the second answer still breaks the rules", async () => {
    const r = run([bad, bad]);
    await r.done;
    expect(r.complete).toHaveBeenCalledTimes(2);
    expect(kinds(r.events)).not.toContain("artifact");
    const last = r.events.at(-1);
    expect(last).toMatchObject({ kind: "error", retryable: true });
    expect(last && last.kind === "error" && last.message).toContain("still count toward your usage");
  });

  it("ends with a final error when the member's usage is spent", async () => {
    const r = run([new ModelError("Your usage for this month is spent.", 402)]);
    await r.done;
    expect(r.events.at(-1)).toEqual({ kind: "error", message: "Your usage for this month is spent.", retryable: false });
  });

  it("ends with a retryable error when the model fails", async () => {
    const r = run([new ModelError("upstream", 502)]);
    await r.done;
    expect(r.events.at(-1)).toMatchObject({ kind: "error", retryable: true });
  });

  it("stops before any model call when the app says this job already started", async () => {
    const events: AgentEvent[] = [];
    const complete = vi.fn(async () => good);
    await runPortfolioJob(job, { complete, emit: async (e) => {
        events.push(...e);
        return true;
      },
    });
    expect(complete).not.toHaveBeenCalled();
    expect(events.map((e) => e.kind)).toEqual(["plan", "step", "step", "status"]);
  });

  it("still posts the draft when only a progress post fails", async () => {
    const events: AgentEvent[] = [];
    const emit = vi.fn(async (batch: AgentEvent[], id?: string) => {
      if (id === "portfolio-checking") throw new Error("busy");
      events.push(...batch);
    });
    await runPortfolioJob(job, { complete: async () => good, emit });
    expect(events.at(-1)?.kind).toBe("done");
  });

  it("sends the same batch id for the same batch every time", async () => {
    const ids: (string | undefined)[] = [];
    await runPortfolioJob(job, { complete: async () => good, emit: async (_e, id) => void ids.push(id) });
    expect(ids).toEqual(["portfolio-start", "portfolio-checking", "portfolio-final"]);
  });

  it("still ends the run when sending an event fails", async () => {
    const emit = vi.fn(async () => {
      throw new Error("down");
    });
    await expect(runPortfolioJob(job, { complete: async () => good, emit })).resolves.toBeUndefined();
  });
});
