/**
 * The Portfolio run itself: one drafting call, the checks in portfolio.ts, one retry that tells the model what broke, and
 * the events a run page shows. It holds no keys and knows no network: the caller passes `complete` (the LLM proxy Worker
 * calls OpenCode Go, development uses a local stand-in) and `emit` (the Worker posts to the app, development ingests
 * directly). Import-free apart from its siblings so the Worker can bundle it.
 */
import type { AgentEvent } from "./events";
import { buildMessages, checkAnswer, DRAFT_ARTIFACT_NAME, FORMAT_INFO, retryMessages, toDraft, type Message, type PortfolioJob } from "./portfolio";

/** Thrown by `complete`. A 402 means the member's usage is spent, so trying again would not help. */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type PortfolioDeps = {
  complete: (messages: Message[]) => Promise<string>;
  emit: (events: AgentEvent[]) => Promise<void>;
};

const STEPS = [
  { id: "read", title: "Read your projects" },
  { id: "draft", title: "Draft the lines" },
  { id: "check", title: "Check every line against its source" },
];

export async function runPortfolioJob(job: PortfolioJob, { complete, emit }: PortfolioDeps): Promise<void> {
  const label = FORMAT_INFO[job.format].label.toLowerCase();
  const steps = STEPS.map((s) => (s.id === "draft" ? { ...s, title: "Draft the " + label } : s));
  const fail = (err: unknown) => {
    if (err instanceof ModelError) {
      return emit([{ kind: "error", message: err.status === 402 ? err.message : "The model did not answer. Nothing was charged for the failed part. Try again.", retryable: err.status !== 402 }]);
    }
    return emit([{ kind: "error", message: "The draft could not be made. Try again.", retryable: true }]);
  };

  try {
    await emit([
      { kind: "plan", summary: "Draft " + label + " from " + job.sources.length + " " + (job.sources.length === 1 ? "source" : "sources"), steps },
      { kind: "step", stepId: "read", state: "done" },
      { kind: "step", stepId: "draft", state: "active" },
      { kind: "status", verb: "Drafting" },
    ]);

    const first = await complete(buildMessages(job));
    await emit([{ kind: "step", stepId: "draft", state: "done" }, { kind: "step", stepId: "check", state: "active" }, { kind: "status", verb: "Checking every line" }]);

    let checked = checkAnswer(job, first);
    if (!checked.ok) {
      await emit([{ kind: "status", verb: "Fixing " + checked.violations.length + (checked.violations.length === 1 ? " problem" : " problems") }]);
      checked = checkAnswer(job, await complete(retryMessages(job, first, checked.violations)));
    }
    if (!checked.ok) {
      await emit([
        { kind: "step", stepId: "check", state: "failed" },
        { kind: "error", message: "The draft kept breaking the rules for " + label + ", so none of it was kept. Nothing was charged for the failed part. Try again, or choose fewer projects.", retryable: true },
      ]);
      return;
    }

    const draft = toDraft(job, checked.lines);
    await emit([
      { kind: "artifact", type: "portfolio", name: DRAFT_ARTIFACT_NAME, label: FORMAT_INFO[job.format].label, text: JSON.stringify(draft) },
      { kind: "step", stepId: "check", state: "done" },
      { kind: "done", summary: "Drafted " + draft.lines.length + (draft.lines.length === 1 ? " line" : " lines") + ", each linked to what it came from." },
    ]);
  } catch (err) {
    await fail(err).catch(() => undefined);
  }
}
