import { GO_MAX_TOKENS } from "../../../lib/agents/models";
import { modelFailure, RunFailure } from "./failure";
import { retryFetch } from "./http";

/** A completion that has not answered after this long is given up on, so a hung call cannot use up the run's minutes. */
const TIMEOUT_MS = 3 * 60_000;

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type CompleteOptions = {
  proxyUrl: string;
  token: string;
  /** A role of the proxy (docs/agents-protocol.md), never a provider model. */
  role: "write";
  messages: ChatMessage[];
  /** Milliseconds left of the run. No call starts once it is zero, and a call is cut off when it runs out. */
  remainingMs?: () => number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * One plain chat completion through the LLM proxy: no tools, no session, no streaming. A 402 (the member's usage is spent)
 * and any other failure become a `RunFailure` like they do in a Pi session, so the callers treat them the same way.
 */
export async function chatComplete(o: CompleteOptions): Promise<string> {
  const outOfTime = () => new RunFailure("The run used all of its minutes.", true, "cap");
  const left = o.remainingMs?.() ?? Infinity;
  if (left <= 0) throw outOfTime();
  let res: Response;
  try {
    res = await retryFetch(
      `${o.proxyUrl}/v1/chat/completions`,
      { method: "POST", headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" }, body: JSON.stringify({ model: o.role, messages: o.messages, stream: false, max_tokens: GO_MAX_TOKENS }), signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left)) },
      { fetch: o.fetch, sleep: o.sleep },
    );
  } catch (err) {
    if ((o.remainingMs?.() ?? Infinity) <= 0) throw outOfTime();
    throw modelFailure(err instanceof Error ? err.message : "", "build");
  }
  if (!res.ok) throw modelFailure(`${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`, "build");
  const body = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: unknown } }> } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw modelFailure("empty answer", "build");
  return content;
}
