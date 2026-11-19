import type { AgentEvent, PlanStep } from "../../../lib/agents/events";
import { cleanCopy, clip } from "./copy";
import { modelFailure, RunFailure } from "./failure";
import { PiEventMapper } from "./event-map";
import type { CreateSession } from "./session";
import { planSystemPrompt, planUserPrompt } from "./prompts";

export type Plan = { summary?: string; steps: PlanStep[] };

const FALLBACK: Record<"build" | "edit", string[]> = {
  build: ["Set up the project", "Write the page and styles", "Add the behavior", "Check the build"],
  edit: ["Make the change", "Check the build"],
};

/** Reads the first JSON object in a model answer, which may sit inside a code fence or after a sentence. */
export function parsePlan(text: string, mode: "build" | "edit"): Plan {
  const max = mode === "build" ? 6 : 3;
  const fallback = (): Plan => ({ steps: FALLBACK[mode].map((title, i) => ({ id: `s${i + 1}`, title })) });
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return fallback();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return fallback();
  }
  const object = parsed as { summary?: unknown; steps?: unknown };
  const titles = (Array.isArray(object.steps) ? object.steps : [])
    .map((s) => (typeof s === "string" ? s : typeof (s as { title?: unknown })?.title === "string" ? (s as { title: string }).title : ""))
    .map((t) => clip(cleanCopy(t).replace(/\s+/g, " ").trim().replace(/[.:]+$/, ""), 80))
    .filter(Boolean)
    .slice(0, max);
  if (titles.length === 0) return fallback();
  const summary = typeof object.summary === "string" ? clip(cleanCopy(object.summary).replace(/\s+/g, " ").trim(), 200) : "";
  return { ...(summary ? { summary } : {}), steps: titles.map((title, i) => ({ id: `s${i + 1}`, title })) };
}

/**
 * The planning call: one model call with no tools that answers with the checklist as JSON. A new app is planned by the
 * `plan` role and a change by the cheaper `build` role. An answer that is not usable becomes a fixed plan, because a
 * plan is a progress display and a bad one is no reason to lose the run.
 */
export async function makePlan(o: { createSession: CreateSession; mode: "build" | "edit"; request: string; emit: (event: AgentEvent) => void; cwd: string }): Promise<Plan> {
  o.emit({ kind: "status", verb: "Planning" });
  const handle = await o.createSession({ role: o.mode === "build" ? "plan" : "build", systemPrompt: planSystemPrompt(o.mode), tools: [] });
  const mapper = new PiEventMapper({ emit: o.emit, cwd: o.cwd, prefix: "p-" });
  const unsubscribe = handle.session.subscribe((event) => mapper.handle(event));
  try {
    await handle.session.prompt(planUserPrompt(o.mode, o.request));
    mapper.finish();
    const outcome = handle.lastOutcome();
    if (outcome.error) throw modelFailure(outcome.error, o.mode);
    return parsePlan(outcome.text, o.mode);
  } catch (err) {
    if (err instanceof RunFailure) throw err;
    throw modelFailure(err instanceof Error ? err.message : "", o.mode);
  } finally {
    unsubscribe();
    await handle.dispose();
  }
}
