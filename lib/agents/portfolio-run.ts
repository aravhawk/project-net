import "server-only";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRuns, entries, users, type AgentRun } from "@/lib/db/schema";
import { APP_URL } from "@/lib/env";
import { UserError } from "@/lib/errors";
import type { GithubClient } from "@/lib/github/app";
import { agentsMode, getAgentProxySecret } from "./env";
import { memberMayBuild, poolIsBusy, recordRequest } from "./metering";
import {
  FORMAT_INFO,
  MAX_PORTFOLIO_ENTRIES,
  MAX_PORTFOLIO_JOB_BYTES,
  MAX_SOURCE_TEXT_CHARS,
  MAX_SOURCES,
  MAX_TARGET_CHARS,
  isFormat,
  type PortfolioFormat,
  type PortfolioJob,
  type PortfolioSource,
} from "./portfolio";
import { runPortfolioJob } from "./portfolio-job";
import { createRun, ingestEvents } from "./runs";
import { getConnection } from "./launch-kit";
import { signToken } from "./signing";

const UPDATES_PER_PROJECT = 4;
const COMMITS_PER_REPO = 10;
const REPOS_PER_RUN = 3;
const RUN_TOKEN_SECONDS = 20 * 60;
const RELAY_ACCEPT_TIMEOUT_MS = 15_000;
const RESUMED_PER_PASS = 5;
const GITHUB_REPO = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

export type PortfolioEntryChoice = { id: string; kind: "project" | "research"; title: string; summary: string | null; publishedAt: Date };

/** The member's own published projects and research, newest first: what a Portfolio draft can be built from. */
export async function listPortfolioEntries(db: DbOrTx, userId: string, limit = 50): Promise<PortfolioEntryChoice[]> {
  const rows = await db
    .select({ id: entries.id, kind: entries.kind, title: entries.title, summary: entries.summary, publishedAt: entries.publishedAt })
    .from(entries)
    .where(and(eq(entries.authorId, userId), inArray(entries.kind, ["project", "research"]), isNull(entries.deletedAt), isNull(entries.hiddenAt)))
    .orderBy(desc(entries.publishedAt), entries.id)
    .limit(limit);
  return rows.map((r) => ({ id: r.id, kind: r.kind as "project" | "research", title: r.title ?? "Untitled", summary: r.summary, publishedAt: r.publishedAt }));
}

const clip = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max - 1).trimEnd() + "…");
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

async function loadChosen(db: DbOrTx, userId: string, entryIds: string[]) {
  const chosen = await db
    .select()
    .from(entries)
    .where(and(inArray(entries.id, entryIds), eq(entries.authorId, userId), inArray(entries.kind, ["project", "research"]), isNull(entries.deletedAt), isNull(entries.hiddenAt)));
  if (chosen.length !== entryIds.length) throw new UserError("One of those projects was not found. Choose from your own published projects.", "invalid");
  return entryIds.map((id) => chosen.find((e) => e.id === id)!);
}

/** Room for the target, the format and JSON escaping around the sources. */
const SOURCE_BYTES_BUDGET = MAX_PORTFOLIO_JOB_BYTES - 16 * 1024;
const utf8 = (text: string) => new TextEncoder().encode(text).length;

/**
 * Collects what the draft may point to: each chosen entry, its latest updates, and the latest commits of a public
 * repository the entry links to when the member connected GitHub and owns that repository, limited to commits the
 * member's own account made. Every source gets an id the model cites and the member can follow. The sources are kept
 * under the size the Worker accepts: every chosen project always stays, and the last updates and commits are dropped
 * first when there is too much.
 */
export async function gatherSources(db: DbOrTx, client: GithubClient | null, userId: string, entryIds: string[]): Promise<PortfolioSource[]> {
  const ordered = await loadChosen(db, userId, entryIds);

  const ranked = db
    .select({
      id: entries.id,
      parentId: entries.parentId,
      bodyMd: entries.bodyMd,
      publishedAt: entries.publishedAt,
      rank: sql<number>`row_number() over (partition by ${entries.parentId} order by ${entries.publishedAt} desc, ${entries.id} desc)`.mapWith(Number).as("rank"),
    })
    .from(entries)
    .where(and(inArray(entries.parentId, entryIds), eq(entries.kind, "update"), eq(entries.authorId, userId), isNull(entries.deletedAt), isNull(entries.hiddenAt)))
    .as("ranked");
  const updates = await db
    .select({ id: ranked.id, parentId: ranked.parentId, bodyMd: ranked.bodyMd, publishedAt: ranked.publishedAt })
    .from(ranked)
    .where(lte(ranked.rank, UPDATES_PER_PROJECT))
    .orderBy(desc(ranked.publishedAt), desc(ranked.id));

  const connection = client ? await getConnection(db, userId) : null;
  const repos = connection && client ? await client.listRepos(connection.installationId).catch(() => []) : [];
  const own = new Map(repos.filter((r) => !r.isPrivate && r.owner.toLowerCase() === connection?.accountLogin.toLowerCase()).map((r) => [r.fullName.toLowerCase(), r]));

  type Draft = Omit<PortfolioSource, "id" | "project"> & { entryIndex: number };
  const drafts: Draft[] = [];
  const seenRepos = new Set<string>();
  for (const [entryIndex, entry] of ordered.entries()) {
    const title = entry.title ?? "Untitled";
    const lines = [
      "Title: " + title,
      "Kind: " + entry.kind,
      entry.projectStatus ? "Status: " + entry.projectStatus : null,
      "Published: " + day(entry.publishedAt),
      entry.tags.length ? "Tags: " + entry.tags.join(", ") : null,
      entry.summary ? "Summary: " + entry.summary : null,
      entry.links.length ? "Links: " + entry.links.map((l) => l.label + " " + l.url).join("; ") : null,
      "Body:\n" + entry.bodyMd,
    ].filter((l): l is string => l !== null);
    drafts.push({ entryIndex, kind: entry.kind as "project" | "research", label: title, text: clip(lines.join("\n"), MAX_SOURCE_TEXT_CHARS), url: "/e/" + entry.id });

    for (const update of updates.filter((u) => u.parentId === entry.id)) {
      drafts.push({
        entryIndex,
        kind: "update",
        label: "Update on " + title + ", " + day(update.publishedAt),
        text: clip("Update on " + title + " from " + day(update.publishedAt) + ":\n" + update.bodyMd, MAX_SOURCE_TEXT_CHARS),
        url: "/e/" + update.id,
      });
    }

    if (!client || !connection) continue;
    for (const link of entry.links) {
      const match = GITHUB_REPO.exec(link.url);
      const repo = match && own.get((match[1] + "/" + match[2]).toLowerCase());
      if (!repo || seenRepos.has(repo.fullName) || seenRepos.size >= REPOS_PER_RUN) continue;
      seenRepos.add(repo.fullName);
      const commits = await client.listCommits(connection.installationId, repo.fullName, COMMITS_PER_REPO, connection.accountLogin).catch(() => []);
      for (const c of commits) {
        drafts.push({
          entryIndex,
          kind: "commit",
          label: "Commit " + c.sha.slice(0, 7) + " in " + repo.fullName,
          text: clip("Commit to " + repo.fullName + " on " + day(c.date || entry.publishedAt) + ": " + c.message, MAX_SOURCE_TEXT_CHARS),
          url: c.url,
        });
      }
    }
  }

  const isRequired = (d: Draft) => d.kind === "project" || d.kind === "research";
  const kept = [...drafts];
  const bytes = () => utf8(JSON.stringify(kept.map((d, i) => ({ id: "S" + (i + 1), kind: d.kind, label: d.label, text: d.text, url: d.url, project: "S99" }))));
  while ((kept.length > MAX_SOURCES || bytes() > SOURCE_BYTES_BUDGET) && kept.some((d) => !isRequired(d))) kept.splice(kept.map(isRequired).lastIndexOf(false), 1);
  const projectIds = new Map<number, string>();
  kept.forEach((d, i) => {
    if (isRequired(d)) projectIds.set(d.entryIndex, "S" + (i + 1));
  });
  return kept.map(({ entryIndex, ...s }, i) => ({ ...s, id: "S" + (i + 1), ...(isRequired(s as Draft) ? {} : { project: projectIds.get(entryIndex)! }) }));
}

export function maxLinesFor(format: PortfolioFormat, projects: number): number {
  if (format === "common_app") return projects;
  return format === "resume" ? Math.min(10, projects * 3) : 12;
}

export type PortfolioDispatch = (run: AgentRun, job: PortfolioJob) => Promise<void>;

/**
 * Hands the job to the Netlify background function (netlify/functions/portfolio-background.mts), which answers 202 at once
 * and then stays on the line to the LLM proxy Worker for up to fifteen minutes. A server action or its `after()` cannot do
 * that itself: Netlify stops them at 60 seconds, and the Worker only keeps working about 30 seconds past a hang up.
 */
export const dispatchToRelay: PortfolioDispatch = async (run, job) => {
  const token = await signToken(getAgentProxySecret(), "run", run.id, RUN_TOKEN_SECONDS);
  const base = (process.env.URL?.trim() || APP_URL).replace(/\/$/, "");
  const res = await fetch(base + "/.netlify/functions/portfolio-background", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(job),
    signal: AbortSignal.timeout(RELAY_ACCEPT_TIMEOUT_MS),
  });
  await res.body?.cancel();
  if (res.status !== 202) throw new Error("The background function answered " + res.status);
};

/** Development: drafts from the sources themselves, through the same job, checks and event ingestion the Worker feeds. */
export function fakeDispatch(db: Db): PortfolioDispatch {
  return async (run, job) => {
    const info = FORMAT_INFO[job.format];
    const complete = async () => {
      const pieces = job.sources
        .filter((s) => s.kind === "project" || s.kind === "research")
        .slice(0, job.maxLines)
        .map((s) => ({ id: s.id, text: /^Summary: (.+)$/m.exec(s.text)?.[1] ?? s.label }));
      const fit = (text: string) => {
        const limit = info.lineLimit ?? 200;
        const flat = text.replace(/[–—!]/g, ",").trim().replace(/[.]+$/, "");
        return flat.length <= limit ? flat + "." : flat.slice(0, limit - 1).replace(/\s+\S*$/, "") + ".";
      };
      const lines = pieces.map((p) => ({ text: fit(p.text), sources: [p.id] }));
      if (lines.length < info.minLines) lines.push({ text: fit(job.sources[0].label), sources: [job.sources[0].id] });
      await recordRequest(db, { runId: run.id, role: "write_formal", model: "fake-model", usagePct: 0.018, tokens: { in: 1400, out: 260, cacheRead: 0, cacheWrite: 0 } });
      return JSON.stringify({ lines });
    };
    await runPortfolioJob(job, { complete, emit: async (events, batchId) => (await ingestEvents(db, run.id, events, new Date(), batchId)).duplicate === true });
  };
}

export type StartedPortfolio = { run: AgentRun; launch: () => Promise<void> };

/** Moves a queued Portfolio run to running. Null when something else (another pass, a cancel) got to it first. */
async function claimPortfolio(db: Db, runId: string): Promise<AgentRun | null> {
  const [run] = await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "queued"))).returning();
  return run ?? null;
}

type Options = NonNullable<NonNullable<AgentRun["options"]>["portfolio"]>;

/** Gathers the sources of a claimed run and hands the job on. Anything that goes wrong ends the run with a message the member can read. */
async function runDraft(db: Db, client: GithubClient | null, dispatch: PortfolioDispatch, run: AgentRun, options: Options) {
  try {
    const sources = await gatherSources(db, client, run.userId, options.entryIds);
    await dispatch(run, { format: options.format, target: options.target ?? null, sources, maxLines: maxLinesFor(options.format, options.entryIds.length) });
  } catch (err) {
    const known = err instanceof UserError;
    if (!known) console.error("portfolio run failed to start", run.id, err);
    await ingestEvents(db, run.id, [{ kind: "error", message: known ? err.message : "The draft could not start. Try again.", retryable: !known }]);
  }
}

const defaultDispatch = (db: Db) => (agentsMode() === "live" ? dispatchToRelay : fakeDispatch(db));

/**
 * Creates a Portfolio run for the member and returns it with the function that runs it. A draft needs no sandbox, so it
 * starts at once instead of waiting for a place; the caller runs `launch` after the response (the page follows the run's
 * events). Whether the member may start is settled first and cheaply (the projects are theirs, the rate limit and usage
 * hold); only `launch` then asks GitHub for commits, so a refused start costs no GitHub quota. It still obeys the shared
 * pool guard: while the pool's five hour window is over its limit the run stays queued, and `resumeQueuedPortfolios`
 * (the maintenance pass) starts it once the pool clears. Counts against the member's usage like any other run.
 */
export async function startPortfolio(
  db: Db,
  client: GithubClient | null,
  userId: string,
  input: { format: string; entryIds: string[]; target?: string | null },
  dispatch: PortfolioDispatch = defaultDispatch(db),
): Promise<StartedPortfolio> {
  if (!isFormat(input.format)) throw new UserError("Choose a format.", "invalid");
  const entryIds = [...new Set(input.entryIds)];
  if (entryIds.length < 1) throw new UserError("Choose at least one project.", "invalid");
  if (entryIds.length > MAX_PORTFOLIO_ENTRIES) throw new UserError("Choose at most " + MAX_PORTFOLIO_ENTRIES + " projects.", "invalid");
  const target = input.target?.trim() || null;
  if (target && target.length > MAX_TARGET_CHARS) throw new UserError("Keep what it is for under " + MAX_TARGET_CHARS + " characters.", "invalid");

  await loadChosen(db, userId, entryIds);
  const label = FORMAT_INFO[input.format].label;
  const options = { format: input.format, entryIds, target };
  const queued = await createRun(db, userId, { agent: "portfolio", prompt: label + (target ? " for " + target : ""), title: label, options: { portfolio: options } });
  if (await poolIsBusy(db)) return { run: queued, launch: async () => undefined };
  const run = await claimPortfolio(db, queued.id);
  if (!run) return { run: queued, launch: async () => undefined };
  return { run, launch: () => runDraft(db, client, dispatch, run, options) };
}

/**
 * Starts the Portfolio runs that waited for the shared pool, oldest first, while the pool has room. The sources are
 * gathered again now (only for a member who is still active and has not asked to delete their account; otherwise the run
 * fails without anything being sent), so a draft sees the member's projects as they are when it starts; a project deleted
 * in the meantime fails the run with a plain message. Dispatching only hands the job to the background function, so this
 * is quick enough for the maintenance pass.
 */
export async function resumeQueuedPortfolios(db: Db, client: GithubClient | null, dispatch: PortfolioDispatch = defaultDispatch(db), now = new Date()): Promise<{ started: number }> {
  const waiting = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.agent, "portfolio"), eq(agentRuns.status, "queued")))
    .orderBy(asc(agentRuns.queuedAt))
    .limit(RESUMED_PER_PASS);
  let started = 0;
  for (const queued of waiting) {
    if (await poolIsBusy(db, now)) break;
    const run = await claimPortfolio(db, queued.id);
    if (!run) continue;
    started += 1;
    const options = run.options?.portfolio;
    const [owner] = await db.select({ status: users.status, deletionRequestedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, run.userId));
    if (!owner || !memberMayBuild(owner)) {
      await ingestEvents(db, run.id, [{ kind: "error", message: "This draft did not start because the account is no longer active.", retryable: false }]);
      continue;
    }
    if (!options || !isFormat(options.format)) {
      await ingestEvents(db, run.id, [{ kind: "error", message: "This run has no projects.", retryable: false }]);
      continue;
    }
    await runDraft(db, client, dispatch, run, options);
  }
  return { started };
}
