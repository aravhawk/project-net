import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRuns, entries, type AgentRun } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import type { GithubClient } from "@/lib/github/app";
import { agentsMode, getAgentProxySecret } from "./env";
import { recordRequest } from "./metering";
import {
  FORMAT_INFO,
  MAX_PORTFOLIO_ENTRIES,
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

/**
 * Collects what the draft may point to: each chosen entry, its latest updates, and the latest commits of a public
 * repository the entry links to when the member connected GitHub and owns that repository. Every source gets an id the
 * model cites and the member can follow.
 */
export async function gatherSources(db: DbOrTx, client: GithubClient | null, userId: string, entryIds: string[]): Promise<PortfolioSource[]> {
  const chosen = await db
    .select()
    .from(entries)
    .where(and(inArray(entries.id, entryIds), eq(entries.authorId, userId), inArray(entries.kind, ["project", "research"]), isNull(entries.deletedAt), isNull(entries.hiddenAt)));
  if (chosen.length !== entryIds.length) throw new UserError("One of those projects was not found. Choose from your own published projects.", "invalid");
  const ordered = entryIds.map((id) => chosen.find((e) => e.id === id)!);

  const updates = await db
    .select()
    .from(entries)
    .where(and(inArray(entries.parentId, entryIds), eq(entries.kind, "update"), eq(entries.authorId, userId), isNull(entries.deletedAt), isNull(entries.hiddenAt)))
    .orderBy(desc(entries.publishedAt));

  const connection = client ? await getConnection(db, userId) : null;
  const repos = connection && client ? await client.listRepos(connection.installationId).catch(() => []) : [];
  const own = new Map(repos.filter((r) => !r.isPrivate && r.owner.toLowerCase() === connection?.accountLogin.toLowerCase()).map((r) => [r.fullName.toLowerCase(), r]));

  const sources: Omit<PortfolioSource, "id">[] = [];
  const seenRepos = new Set<string>();
  for (const entry of ordered) {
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
    sources.push({ kind: entry.kind as "project" | "research", label: title, text: clip(lines.join("\n"), MAX_SOURCE_TEXT_CHARS), url: "/e/" + entry.id });

    for (const update of updates.filter((u) => u.parentId === entry.id).slice(0, UPDATES_PER_PROJECT)) {
      sources.push({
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
      const commits = await client.listCommits(connection.installationId, repo.fullName, COMMITS_PER_REPO).catch(() => []);
      for (const c of commits) {
        sources.push({
          kind: "commit",
          label: "Commit " + c.sha.slice(0, 7) + " in " + repo.fullName,
          text: "Commit to " + repo.fullName + " on " + day(c.date || entry.publishedAt) + ": " + c.message,
          url: c.url,
        });
      }
    }
  }
  return sources.slice(0, MAX_SOURCES).map((s, i) => ({ ...s, id: "S" + (i + 1) }));
}

export function maxLinesFor(format: PortfolioFormat, projects: number): number {
  if (format === "common_app") return projects;
  return format === "resume" ? Math.min(10, projects * 3) : 12;
}

export type PortfolioDispatch = (run: AgentRun, job: PortfolioJob) => Promise<void>;

/** Hands the job to the LLM proxy Worker and stays on the line until it ends, so the Worker's invocation lives that long. */
export const dispatchToWorker: PortfolioDispatch = async (run, job) => {
  const token = await signToken(getAgentProxySecret(), "run", run.id, RUN_TOKEN_SECONDS);
  const res = await fetch(process.env.LLM_PROXY_URL!.trim().replace(/\/$/, "") + "/portfolio", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(job),
    signal: AbortSignal.timeout(170_000),
  });
  if (!res.ok) throw new Error("The proxy answered " + res.status);
  await res.text();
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
    await runPortfolioJob(job, { complete, emit: async (events) => void (await ingestEvents(db, run.id, events)) });
  };
}

export type StartedPortfolio = { run: AgentRun; launch: () => Promise<void> };

/**
 * Creates a Portfolio run for the member and returns it with the function that runs it. A draft needs no sandbox, so it
 * starts at once instead of waiting in the queue; the caller runs `launch` after the response (the page follows the
 * run's events). Counts against the member's usage like any other run.
 */
export async function startPortfolio(
  db: Db,
  client: GithubClient | null,
  userId: string,
  input: { format: string; entryIds: string[]; target?: string | null },
  dispatch: PortfolioDispatch = agentsMode() === "live" ? dispatchToWorker : fakeDispatch(db),
): Promise<StartedPortfolio> {
  if (!isFormat(input.format)) throw new UserError("Choose a format.", "invalid");
  const entryIds = [...new Set(input.entryIds)];
  if (entryIds.length < 1) throw new UserError("Choose at least one project.", "invalid");
  if (entryIds.length > MAX_PORTFOLIO_ENTRIES) throw new UserError("Choose at most " + MAX_PORTFOLIO_ENTRIES + " projects.", "invalid");
  const target = input.target?.trim() || null;
  if (target && target.length > MAX_TARGET_CHARS) throw new UserError("Keep what it is for under " + MAX_TARGET_CHARS + " characters.", "invalid");

  const sources = await gatherSources(db, client, userId, entryIds);
  const label = FORMAT_INFO[input.format].label;
  const queued = await createRun(db, userId, {
    agent: "portfolio",
    prompt: label + (target ? " for " + target : ""),
    title: label,
    options: { portfolio: { format: input.format, entryIds, target } },
  });
  const [run] = await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(and(eq(agentRuns.id, queued.id), eq(agentRuns.status, "queued"))).returning();
  const job: PortfolioJob = { format: input.format, target, sources, maxLines: maxLinesFor(input.format, entryIds.length) };

  const launch = async () => {
    try {
      await dispatch(run, job);
    } catch (err) {
      console.error("portfolio run failed to start", run.id, err);
      await ingestEvents(db, run.id, [{ kind: "error", message: "The draft could not start. Nothing was charged. Try again.", retryable: true }]);
    }
  };
  return { run, launch };
}
