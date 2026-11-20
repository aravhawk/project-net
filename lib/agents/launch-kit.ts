import "server-only";
import { posix } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRuns, githubInstallations, type AgentRun, type GithubInstallation } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { getGithubClient, repoProblem, type GithubClient, type GithubRepo } from "@/lib/github/app";
import { agentsMode, getAgentProxySecret } from "./env";
import { getSandboxProvider } from "./sandbox";
import type { FakeSandboxProvider } from "./sandbox/fake";
import { createRun, readEvents } from "./runs";
import { foldStoredEvents, type ArtifactView } from "./run-view";
import { signToken } from "./signing";

export type LaunchKitOutputs = { readme: boolean; gif: boolean; cover: boolean; posts: boolean };
export const OUTPUT_KEYS = ["readme", "gif", "cover", "posts"] as const;

export type RepoChoice = GithubRepo & { eligible: boolean; reason: string | null };

export async function getConnection(db: DbOrTx, userId: string): Promise<GithubInstallation | null> {
  const [row] = await db.select().from(githubInstallations).where(eq(githubInstallations.userId, userId));
  return row ?? null;
}

/** Records the installation a member made. One installation belongs to one member; a member has one. */
export async function saveConnection(db: Db, userId: string, input: { installationId: number; accountLogin: string }): Promise<void> {
  const [taken] = await db.select({ userId: githubInstallations.userId }).from(githubInstallations).where(eq(githubInstallations.installationId, input.installationId));
  if (taken && taken.userId !== userId) throw new UserError("That GitHub installation is connected to another member.", "forbidden");
  await db
    .insert(githubInstallations)
    .values({ userId, ...input })
    .onConflictDoUpdate({ target: githubInstallations.userId, set: { installationId: input.installationId, accountLogin: input.accountLogin } });
}

/** Forgets the connection and removes the installation from the member's GitHub account. */
export async function disconnectGithub(db: Db, userId: string, client: GithubClient | null = getGithubClient()): Promise<void> {
  const connection = await getConnection(db, userId);
  if (!connection) return;
  await db.delete(githubInstallations).where(eq(githubInstallations.userId, userId));
  await client?.uninstall(connection.installationId).catch(() => undefined);
}

function choose(repo: GithubRepo, account: string): RepoChoice {
  const reason = repoProblem(repo, account);
  return { ...repo, eligible: reason === null, reason };
}

/** The repositories the member shared with the app, each marked usable or not with the reason. */
export async function listRepoChoices(db: DbOrTx, userId: string, client: GithubClient | null = getGithubClient()): Promise<{ account: string; repos: RepoChoice[] } | null> {
  const connection = await getConnection(db, userId);
  if (!connection || !client) return null;
  const repos = await client.listRepos(connection.installationId);
  return { account: connection.accountLogin, repos: repos.map((r) => choose(r, connection.accountLogin)) };
}

export async function startLaunchKit(
  db: Db,
  client: GithubClient | null,
  userId: string,
  input: { repo: string; outputs: LaunchKitOutputs; offPeak?: boolean },
): Promise<AgentRun> {
  if (!client) throw new UserError("Launch Kit is not available yet.", "unavailable");
  if (!OUTPUT_KEYS.some((k) => input.outputs[k])) throw new UserError("Choose at least one thing to make.", "invalid");
  const connection = await getConnection(db, userId);
  if (!connection) throw new UserError("Connect GitHub first.", "invalid");
  const choice = (await listRepoChoices(db, userId, client))?.repos.find((r) => r.fullName === input.repo);
  if (!choice) throw new UserError("Project Network cannot see that repository. Choose one you shared with it.", "invalid");
  if (!choice.eligible) throw new UserError(choice.reason ?? "That repository cannot be used.", "invalid");
  return createRun(db, userId, {
    agent: "launch_kit",
    prompt: `Launch Kit for ${choice.fullName}`,
    title: `Launch Kit: ${choice.fullName}`,
    repoUrl: choice.htmlUrl,
    offPeak: input.offPeak,
    options: {
      launchKit: {
        repo: choice.fullName,
        branch: choice.defaultBranch,
        installationId: connection.installationId,
        outputs: { readme: input.outputs.readme, gif: input.outputs.gif, cover: input.outputs.cover, posts: input.outputs.posts },
      },
    },
  });
}

export type FetchArtifact = (run: AgentRun, name: string) => Promise<{ bytes: Buffer; contentType: string } | null>;

/** A file the run made, read from where the runner put it: the apps Worker, or the fake sandbox's folder in development. */
export const fetchArtifact: FetchArtifact = async (run, name) => {
  if (agentsMode() !== "live") {
    const provider = await getSandboxProvider();
    return provider.name === "fake" ? (provider as FakeSandboxProvider).readArtifact(run.id, name) : null;
  }
  if (!run.appSlug) return null;
  const worker = process.env.APPS_WORKER_URL!.trim();
  const token = await signToken(getAgentProxySecret(), "deploy", run.appSlug, 300);
  const res = await fetch(`${worker.replace(/\/$/, "")}/_artifact/${run.appSlug}/${name}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) return null;
  return { bytes: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
};

export async function loadArtifacts(db: DbOrTx, runId: string): Promise<ArtifactView[]> {
  const events = [];
  let after = 0;
  for (let i = 0; i < 20; i += 1) {
    const page = await readEvents(db, runId, after, 500);
    events.push(...page);
    if (page.length < 500) break;
    after = page[page.length - 1].seq;
  }
  return foldStoredEvents(events).artifacts;
}

export type ReadmeComparison = { path: string; before: string | null; after: string };

/** The README the run wrote beside the one in the repository now, for the diff on the run page. Null when there is none or GitHub cannot be reached. */
export async function loadReadmeComparison(db: DbOrTx, client: GithubClient | null, run: AgentRun, artifacts: ArtifactView[]): Promise<ReadmeComparison | null> {
  const after = artifacts.find((a) => a.type === "readme")?.text;
  const options = run.options?.launchKit;
  if (!after || !options || !client) return null;
  const current = await client.getReadme(options.installationId, options.repo, options.branch).catch(() => null);
  const path = readmeTarget(current?.path);
  return { path, before: current?.text ?? null, after: placeDemoLink(after, path) };
}

const readmeTarget = (existing: string | undefined) => (existing && /\.(md|markdown)$/i.test(existing) ? existing : "README.md");

/** The demo GIF is always committed here, from the root of the repository. The runner writes the README for a README at the root. */
const DEMO_GIF_PATH = "docs/demo.gif";

/**
 * The README as it will be committed at `readmePath`: a link to the GIF is relative to the README, so a README in `docs/` or
 * `.github/` gets `demo.gif` or `../docs/demo.gif` and still points to the file committed at the root's `docs/demo.gif`.
 */
export function placeDemoLink(readme: string, readmePath: string): string {
  const target = posix.relative(posix.dirname(readmePath), DEMO_GIF_PATH);
  if (target === DEMO_GIF_PATH) return readme;
  return readme.replace(/(?<![\w/.-])(?:\.\/)?docs\/demo\.gif/g, target);
}

/**
 * Opens the pull request for a finished Launch Kit run, once, after the member asks: a branch with the new README (and the
 * demo GIF the README points to) against the default branch. The app's own installation token does the writing; the
 * sandbox never held one.
 */
export async function openLaunchKitPullRequest(
  db: Db,
  client: GithubClient | null,
  userId: string,
  runId: string,
  fetchFile: FetchArtifact = fetchArtifact,
): Promise<{ url: string }> {
  if (!client) throw new UserError("Launch Kit is not available yet.", "unavailable");
  const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId)));
  const options = run?.options?.launchKit;
  if (!run || run.agent !== "launch_kit" || !options) throw new UserError("That run was not found.", "not_found");
  if (run.status !== "done") throw new UserError("The run has not finished.", "invalid");
  if (run.prUrl && run.prUrl !== PENDING) return { url: run.prUrl };
  const connection = await getConnection(db, userId);
  if (!connection || connection.installationId !== options.installationId) throw new UserError("Connect GitHub again to open the pull request.", "invalid");

  const artifacts = await loadArtifacts(db, run.id);
  const readme = artifacts.find((a) => a.type === "readme")?.text;
  if (!readme) throw new UserError("This run did not write a README.", "invalid");

  const [claimed] = await db.update(agentRuns).set({ prUrl: PENDING }).where(and(eq(agentRuns.id, run.id), isNull(agentRuns.prUrl))).returning({ id: agentRuns.id });
  if (!claimed) throw new UserError("The pull request is already being opened.", "conflict");
  try {
    const current = await client.getReadme(options.installationId, options.repo, options.branch);
    const readmePath = readmeTarget(current?.path);
    const files: { path: string; content: Buffer | string }[] = [{ path: readmePath, content: placeDemoLink(readme, readmePath) }];
    if (readme.includes(DEMO_GIF_PATH)) {
      const gif = artifacts.find((a) => a.type === "gif");
      const file = gif ? await fetchFile(run, gif.name) : null;
      if (file) files.push({ path: DEMO_GIF_PATH, content: file.bytes });
    }
    const pull = await client.openPullRequest({
      installationId: options.installationId,
      repo: options.repo,
      baseBranch: options.branch,
      branch: `pn/launch-kit-${run.id.slice(0, 8)}`,
      title: "Rewrite the README",
      commitMessage: "Rewrite the README with Project Network Launch Kit",
      body: [
        "This pull request was opened for you by Launch Kit on The Project Network, after you asked for it.",
        "",
        "It rewrites the README from the files in this repository. Read it before you merge: the agent can be wrong, and only you know what the project is for.",
        files.length > 1 ? "\nThe demo GIF is added at `docs/demo.gif` and the README points to it." : "",
      ].join("\n"),
      files,
    });
    await db.update(agentRuns).set({ prUrl: pull.url }).where(eq(agentRuns.id, run.id));
    return { url: pull.url };
  } catch (err) {
    await db.update(agentRuns).set({ prUrl: null }).where(and(eq(agentRuns.id, run.id), eq(agentRuns.prUrl, PENDING)));
    throw err;
  }
}

const PENDING = "pending";
