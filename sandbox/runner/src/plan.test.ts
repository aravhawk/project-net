import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import { makePlan, parsePlan } from "./plan";
import type { CreateSession } from "./session";

describe("parsePlan", () => {
  it("reads a JSON answer and renumbers the steps", () => {
    const plan = parsePlan('{"summary":"A timer that roasts you.","steps":[{"id":"a","title":"Set up the project."},{"id":"b","title":"Write the page"},{"title":"Check the build"}]}', "build");
    expect(plan).toEqual({
      summary: "A timer that roasts you.",
      steps: [
        { id: "s1", title: "Set up the project" },
        { id: "s2", title: "Write the page" },
        { id: "s3", title: "Check the build" },
      ],
    });
  });

  it("finds the JSON inside a code fence or after a sentence", () => {
    expect(parsePlan('Here is the plan:\n```json\n{"steps":["One","Two","Three"]}\n```', "build").steps.map((s) => s.title)).toEqual(["One", "Two", "Three"]);
  });

  it("keeps at most six steps for an app and three for a change", () => {
    const text = JSON.stringify({ steps: Array.from({ length: 9 }, (_, i) => `Step ${i}`) });
    expect(parsePlan(text, "build").steps).toHaveLength(6);
    expect(parsePlan(text, "edit").steps).toHaveLength(3);
  });

  it("applies the copy rules to titles and the summary", () => {
    const plan = parsePlan('{"summary":"A timer \u2014 with roasts!","steps":["Write it \u2014 fast!","Ship it \ud83d\ude80"]}', "build");
    expect(plan.summary).toBe("A timer, with roasts.");
    expect(plan.steps.map((s) => s.title)).toEqual(["Write it, fast", "Ship it"]);
  });

  it("falls back to a fixed plan for anything it cannot use", () => {
    for (const text of ["", "no json here", "{not json}", '{"steps":[]}', '{"steps":"nope"}', '{"steps":[{"x":1}]}']) {
      const plan = parsePlan(text, "build");
      expect(plan.steps.length).toBeGreaterThanOrEqual(3);
      expect(plan.steps[0].id).toBe("s1");
    }
    expect(parsePlan("", "edit").steps).toHaveLength(2);
  });
});

describe("makePlan", () => {
  function sessionFactory(answer: { text: string; error?: string }) {
    const requests: Array<Parameters<CreateSession>[0]> = [];
    const create: CreateSession = async (request) => {
      requests.push(request);
      let listener: ((e: { type: string; [k: string]: unknown }) => void) | null = null;
      return {
        session: {
          subscribe: (l) => ((listener = l), () => undefined),
          prompt: async () => {
            listener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
            listener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Thinking about it." } });
            listener?.({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0 } });
          },
          abort: async () => undefined,
        },
        lastOutcome: () => answer,
        dispose: async () => undefined,
      };
    };
    return { create, requests };
  }

  it("asks the plan role with no tools, streams a Planning status and reasoning, and returns the steps", async () => {
    const events: AgentEvent[] = [];
    const { create, requests } = sessionFactory({ text: '{"summary":"A timer.","steps":["One","Two","Three"]}' });
    const plan = await makePlan({ createSession: create, mode: "build", request: "a timer", emit: (e) => events.push(e), cwd: "." });
    expect(requests[0]).toMatchObject({ role: "plan", tools: [] });
    expect(events[0]).toEqual({ kind: "status", verb: "Planning" });
    expect(events.filter((e) => e.kind === "reasoning").map((e) => (e as { id: string }).id)).toEqual(["p-r1", "p-r1"]);
    expect(plan.steps).toHaveLength(3);
  });

  it("plans a change with the build role and a shorter plan", async () => {
    const { create, requests } = sessionFactory({ text: '{"steps":["Change it"]}' });
    await makePlan({ createSession: create, mode: "edit", request: "make it red", emit: () => undefined, cwd: "." });
    expect(requests[0].role).toBe("build");
    expect(requests[0].systemPrompt).toContain("1 to 3 entries");
  });

  it("stops the run on a refused call", async () => {
    const { create } = sessionFactory({ text: "", error: "402: spent" });
    await expect(makePlan({ createSession: create, mode: "build", request: "x", emit: () => undefined, cwd: "." })).rejects.toMatchObject({ retryable: false });
  });
});
