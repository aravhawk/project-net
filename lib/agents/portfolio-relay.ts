import { STEP_CAPS } from "./limits";
import { signBody, verifyToken } from "./signing";

/**
 * The body of netlify/functions/portfolio-background.mts. Keeps a Portfolio draft's line to the LLM proxy Worker open for as long as the draft takes (docs/agents-protocol.md,
 * "Portfolio job"). A server action cannot do it: Netlify stops it at 60 seconds, and the Worker only keeps working
 * about 30 seconds after the caller hangs up. A background function answers the caller with 202 at once and then runs
 * for up to 15 minutes, with no extra service. It holds no state and no model key: the request carries the run token
 * and the job, the Worker checks the token again, and the Worker posts the run's events itself. When the Worker cannot
 * be reached the run is failed here, so the member is not left waiting for the maintenance pass. It never throws,
 * because Netlify would run a failed background function again and the model would be called twice.
 */
export async function relayPortfolio(req: Request): Promise<void> {
  const secret = process.env.AGENT_PROXY_SECRET;
  const proxy = process.env.LLM_PROXY_URL?.trim().replace(/\/$/, "");
  const app = (process.env.URL || process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!secret || !proxy || !app || !token) return console.error("[portfolio] the relay is not configured or the request has no token");
  const runId = await verifyToken(secret, token, "run").catch(() => null);
  if (!runId) return console.error("[portfolio] the run token is not valid");

  try {
    const res = await fetch(proxy + "/portfolio", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: await req.text(),
      signal: AbortSignal.timeout(STEP_CAPS.portfolio.minutes * 60_000),
    });
    if (!res.ok) throw new Error("The proxy answered " + res.status);
    await res.text();
  } catch (err) {
    console.error("[portfolio] the draft for run " + runId + " did not finish:", err instanceof Error ? err.message : err);
    const body = JSON.stringify({ events: [{ kind: "error", message: "The draft could not be made. Try again.", retryable: true }] });
    await fetch(app + "/api/agents/internal/runs/" + encodeURIComponent(runId) + "/events", {
      method: "POST",
      headers: { "content-type": "application/json", ...(await signBody(secret, body)) },
      body,
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }
}
