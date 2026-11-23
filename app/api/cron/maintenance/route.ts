import { timingSafeEqual } from "node:crypto";
import { lt } from "drizzle-orm";
import { purgeDueAccounts } from "@/lib/account/deletion";
import { accountPurgeDeps } from "@/lib/account/purge-deps";
import { purgeExpiredAppSlugs } from "@/lib/agents/app-slugs";
import { finishPendingRunDeletions } from "@/lib/agents/runs";
import { pruneAuthorizations } from "@/lib/agents/metering";
import { defaultSchedulerDeps } from "@/lib/agents/provider";
import { settleDueWeekends } from "@/lib/agents/weekends";
import { maintainAgentRuns } from "@/lib/agents/scheduler";
import { agentsMode } from "@/lib/agents/env";
import { resumeQueuedPortfolios } from "@/lib/agents/portfolio-run";
import { getDb } from "@/lib/db";
import { retryRevocations } from "@/lib/github/revocations";
import { rateLimits } from "@/lib/db/schema";
import { cronSecret } from "@/lib/env";
import { getGithubClient } from "@/lib/github/app";
import { expireInvites } from "@/lib/invites/service";
import { deliverPushes } from "@/lib/push/deliver";
import { retryPendingUploads } from "@/lib/uploads/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const RATE_LIMIT_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;
/** No step may hold the 60 second request for the ones after it: past this, the route moves on and reports the step as timed out. */
const STEP_BUDGET_MS = 12_000;

function authorized(req: Request) {
  if (!cronSecret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${cronSecret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * Every 10 minutes (netlify/functions/cron-maintenance.mts). Every step has its own time budget, so a slow one (the moderation
 * provider can take 15 seconds a call) cannot keep the steps after it from running. Retries moderation for uploads stuck in `pending` (attempts < 5),
 * expires invitations, purges due accounts and retries GitHub App removals. It also prunes old rate limits, retries push
 * notifications, fails overdue builder runs, frees their sandbox places and starts any queued runs that now fit.
 * Then starts the Portfolio drafts that waited for the shared pool (lib/agents/portfolio-run.ts). Each step is isolated so
 * one failure doesn't block the rest.
 */
export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const db = await getDb();
  const out: Record<string, unknown> = {};

  const step = async (name: string, fn: () => Promise<unknown>, budgetMs = STEP_BUDGET_MS) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<{ timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), budgetMs);
    });
    try {
      out[name] = await Promise.race([fn(), timedOut]);
    } catch (err) {
      console.error(`maintenance:${name} failed`, err);
      out[name] = { error: true };
    } finally {
      clearTimeout(timer);
    }
  };

  await step("uploads", () => retryPendingUploads(db, {}, 25, STEP_BUDGET_MS - 3_000));
  await step("invitesExpired", () => expireInvites(db));
  await step("accountsPurged", () => purgeDueAccounts(db, accountPurgeDeps));
  await step("githubRevocations", () => retryRevocations(db));
  await step("pushes", () => deliverPushes(db));
  if (agentsMode() !== "off") await step("agentRuns", async () => maintainAgentRuns(db, defaultSchedulerDeps()));
  if (agentsMode() !== "off") await step("weekends", () => settleDueWeekends(db));
  if (agentsMode() !== "off") await step("portfolios", () => resumeQueuedPortfolios(db, getGithubClient()));
  if (agentsMode() !== "off") await step("runDeletions", () => finishPendingRunDeletions(db));
  await step("appSlugsPurged", () => purgeExpiredAppSlugs(db));
  if (agentsMode() !== "off") await step("authorizationsPruned", () => pruneAuthorizations(db));
  await step("rateLimitsPruned", async () => {
    const rows = await db
      .delete(rateLimits)
      .where(lt(rateLimits.windowStart, new Date(Date.now() - RATE_LIMIT_RETENTION_MS)))
      .returning({ key: rateLimits.key });
    return rows.length;
  });

  return Response.json(out, { headers: { "Cache-Control": "no-store" } });
}
