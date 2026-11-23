import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { posix } from "node:path";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { agentRuns, githubInstallations, githubRevocations, users, type AgentRun, type GithubInstallation } from "@/lib/db/schema";
import { getSessionSecret } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { getGithubClient, repoProblem, type GithubClient, type GithubRepo } from "@/lib/github/app";
import { lockMemberInstallation, queueRevocation, settleRevocation } from "@/lib/github/revocations";
import { agentsMode, getAgentProxySecret } from "./env";
import { getSandboxProvider } from "./sandbox";
import type { FakeSandboxProvider } from "./sandbox/fake";
import { createRun, readEvents } from "./runs";
import { foldStoredEvents, type ArtifactView } from "./run-view";
import { signToken } from "./signing";

export type LaunchKitOutputs = { readme: boolean; gif: boolean; cover: boolean; posts: boolean };
export const OUTPUT_KEYS = ["readme", "gif", "cover", "posts"] as const;

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.+$)[A-Za-z0-9._-]+$/;

export type RepoChoice = GithubRepo & { eligible: boolean; reason: string | null };

export async function getConnection(db: DbOrTx, userId: string): Promise<GithubInstallation | null> {
  const [row] = await db.select({ installation: githubInstallations })
    .from(githubInstallations)
    .innerJoin(users, eq(users.id, githubInstallations.userId))
    .leftJoin(githubRevocations, eq(githubRevocations.installationId, githubInstallations.installationId))
    .where(and(eq(users.id, userId), eq(users.status, "active"), isNull(users.deletionRequestedAt), isNull(githubRevocations.installationId)));
  return row?.installation ?? null;
}

type ConnectionInput = { installationId: number } & ({ accountLogin: string } | { code: string; attach: boolean });

/**
 * Records an installation already proved by the caller, or verifies an OAuth code while holding the installation lock
 * so the proof cannot race an uninstall. The member row lock serializes attachment with account deletion and suspension.
 * Verified installations that cannot be attached, and installations replaced here, are queued for removal.
 */
export async function saveConnection(db: Db, userId: string, input: ConnectionInput, client: GithubClient | null = getGithubClient()): Promise<void> {
  const { installationId } = input;
  const outcome = await db.transaction(async (tx) => {
    const [user] = await tx.select({ status: users.status, deletionRequestedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, userId)).for("update");
    const previous = await lockMemberInstallation(tx, userId, installationId);
    let accountLogin: string;
    if ("code" in input) {
      if (!client) throw new UserError("GitHub is not configured.", "unavailable");
      ({ accountLogin } = await client.completeInstall({ code: input.code, installationId }));
    } else {
      accountLogin = input.accountLogin;
    }

    const [taken] = await tx.select({ userId: githubInstallations.userId }).from(githubInstallations).where(eq(githubInstallations.installationId, installationId));
    if (taken && taken.userId !== userId) return { kind: "taken" as const };
    const pending = await tx.select({ id: githubRevocations.installationId })
      .from(githubRevocations)
      .where(inArray(githubRevocations.installationId, previous === null ? [installationId] : [installationId, previous]));
    if (pending.some(({ id }) => id === installationId)) return { kind: "pending" as const };
    if (!user || user.status !== "active" || user.deletionRequestedAt || ("attach" in input && !input.attach) || pending.length > 0) {
      if (!taken) await queueRevocation(tx, installationId);
      return { kind: "refused" as const, queued: !taken };
    }
    const replaced = previous !== installationId ? previous : null;
    if (replaced !== null) await queueRevocation(tx, replaced);
    await tx
      .insert(githubInstallations)
      .values({ userId, installationId, accountLogin })
      .onConflictDoUpdate({ target: githubInstallations.userId, set: { installationId, accountLogin } });
    return { kind: "saved" as const, replaced };
  });
  if (outcome.kind === "taken") throw new UserError("That GitHub installation is connected to another member.", "forbidden");
  if (outcome.kind === "pending") throw new UserError("That GitHub installation is still being removed.", "forbidden");
  if (outcome.kind === "refused") {
    if (outcome.queued && client) await settleRevocation(db, installationId, (id) => client.uninstall(id));
    throw new UserError("Your account cannot connect GitHub right now.", "forbidden");
  }
  if (outcome.replaced !== null && client) await settleRevocation(db, outcome.replaced, (id) => client.uninstall(id));
}

/**
 * Makes the connection unusable immediately, then removes it from GitHub. The queue and associated connection stay
 * until GitHub confirms the removal, so an account purge also waits if a disconnect is still pending.
 */
export async function disconnectGithub(db: Db, userId: string, client: GithubClient | null = getGithubClient()): Promise<void> {
  const installationId = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const id = await lockMemberInstallation(tx, userId);
    if (id !== null) await queueRevocation(tx, id);
    return id;
  });
  if (installationId !== null && client) await settleRevocation(db, installationId, (id) => client.uninstall(id));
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
  if (!REPO_NAME.test(input.repo)) throw new UserError("Choose a repository from the list.", "invalid");
  const choice = await client.getRepo(connection.installationId, input.repo);
  if (!choice || choice.fullName.toLowerCase() !== input.repo.toLowerCase() || !Number.isSafeInteger(choice.id) || choice.id <= 0) throw new UserError("Project Network cannot see that repository. Choose one you shared with it.", "invalid");
  const problem = repoProblem(choice, connection.accountLogin);
  if (problem) throw new UserError(problem, "invalid");
  return queueRun(db, userId, choice, connection.installationId, input.outputs, input.offPeak);
}

/** Queues a Launch Kit run that reads `repo` on its default branch as it is now. */
function queueRun(db: Db, userId: string, repo: GithubRepo, installationId: number, outputs: LaunchKitOutputs, offPeak?: boolean): Promise<AgentRun> {
  return createRun(db, userId, {
    agent: "launch_kit",
    prompt: `Launch Kit for ${repo.fullName}`,
    title: `Launch Kit: ${repo.fullName}`,
    repoUrl: repo.htmlUrl,
    offPeak,
    options: {
      launchKit: {
        repo: repo.fullName,
        repoId: repo.id,
        branch: repo.defaultBranch,
        installationId,
        outputs: { readme: outputs.readme, gif: outputs.gif, cover: outputs.cover, posts: outputs.posts },
      },
    },
  });
}

export type FetchArtifact = (run: AgentRun, name: string) => Promise<{ bytes: Buffer; contentType: string } | null>;

/**
 * A file the run made, read from where the runner put it: the apps Worker, or the fake sandbox's folder in development.
 * Null means the file is not there (a 404: it expired after 30 days or was never made). A Worker that cannot be reached or
 * answers an error throws a `UserError`, so a caller never mistakes an outage for a missing file.
 */
export const fetchArtifact: FetchArtifact = async (run, name) => {
  if (agentsMode() !== "live") {
    const provider = await getSandboxProvider();
    return provider.name === "fake" ? (provider as FakeSandboxProvider).readArtifact(run.id, name) : null;
  }
  if (!run.appSlug) return null;
  const unavailable = () => new UserError("The run's files could not be read right now. Try again in a moment.", "unavailable");
  const worker = process.env.APPS_WORKER_URL?.trim();
  if (!worker) throw unavailable();
  const token = await signToken(getAgentProxySecret(), "artifact", run.appSlug, 300);
  try {
    const res = await fetch(`${worker.replace(/\/$/, "")}/_artifact/${run.appSlug}/${name}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
    if (res.status === 404) return null;
    if (res.ok) return { bytes: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  } catch {
    throw unavailable();
  }
  throw unavailable();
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

type LaunchKitOptions = NonNullable<NonNullable<AgentRun["options"]>["launchKit"]>;

export type RepoCheck = { problem: string; repo: null; account: null } | { problem: null; repo: GithubRepo; account: string };

/**
 * Asks GitHub, right now, whether the run's repository is still one Launch Kit may touch: the member's connection is the
 * one the run used, the repository is still visible to the installation under the same name, and it is still public, the
 * member's own, not a fork and not archived. `problem` is the reason when it is not; otherwise the repository as GitHub
 * describes it now comes back, with its default branch (which may differ from the run's, see `retargetNote`). A GitHub outage
 * throws a `UserError`: no answer is not a yes. A repository can change after the run was queued or finished, and an
 * installation can still reach it after it went private, so every write waits for this, and so does the token that lets
 * the sandbox read it (`buildRunnerConfig` asks again through `readToken`, which checks with the new token).
 */
export async function checkRepoAccess(db: DbOrTx, client: GithubClient, userId: string, options: LaunchKitOptions): Promise<RepoCheck> {
  const refused = (problem: string): RepoCheck => ({ problem, repo: null, account: null });
  const connection = await getConnection(db, userId);
  if (!connection || connection.installationId !== options.installationId) return refused("Connect GitHub again.");
  if (!Number.isSafeInteger(options.repoId) || !options.repoId) return refused("Start a new run to verify the repository.");
  const current = await client.getRepo(options.installationId, options.repo);
  if (!current || current.id !== options.repoId || current.fullName.toLowerCase() !== options.repo.toLowerCase()) {
    return refused("Project Network can no longer see that repository.");
  }
  const problem = repoProblem(current, connection.accountLogin);
  return problem ? refused(problem) : { problem: null, repo: current, account: connection.accountLogin };
}

/** What the run page says when the default branch is no longer the one the run read: its README was written from the old branch's files. */
const retargetNote = (options: LaunchKitOptions, now: string) => {
  const stale = `The default branch changed from ${options.branch} to ${now} after this run read the repository, so the README it wrote from the files of ${options.branch} will not be used.`;
  return options.regeneratedAs ? `${stale} A new run on ${now} was queued to write it again; find it in your build list.` : `${stale} Opening the pull request queues a new run on ${now} to write it again, and you review that README before anything is opened.`;
};

/**
 * The default branch changed after the run read the repository, so the README it wrote comes from files that are no longer the
 * ones the pull request would sit on, and nothing written from them may be applied. A README is written by a model and cannot
 * be redone in place: a new run reads the new default branch and writes it again, once (the old run remembers it in
 * `regeneratedAs`, claimed before the run is created so a double click queues one), and the member reviews that run's preview
 * before a pull request is opened against the new branch. A run that is refused (usage spent, too many builds) releases the claim.
 */
async function regenerateOnNewBranch(db: Db, run: AgentRun, options: LaunchKitOptions, repo: GithubRepo): Promise<void> {
  const claimed = await db
    .update(agentRuns)
    .set({ options: sql`jsonb_set(${agentRuns.options}, '{launchKit,regeneratedAs}', '"pending"'::jsonb)` })
    .where(and(eq(agentRuns.id, run.id), sql`${agentRuns.options} -> 'launchKit' ->> 'regeneratedAs' is null`))
    .returning({ id: agentRuns.id });
  if (claimed.length === 0) return;
  try {
    const next = await queueRun(db, run.userId, repo, options.installationId, options.outputs);
    await db.update(agentRuns).set({ options: sql`jsonb_set(${agentRuns.options}, '{launchKit,regeneratedAs}', to_jsonb(${next.id}::text))` }).where(eq(agentRuns.id, run.id));
  } catch (err) {
    await db.update(agentRuns).set({ options: sql`${agentRuns.options} #- '{launchKit,regeneratedAs}'` }).where(eq(agentRuns.id, run.id));
    throw err;
  }
}

export type ReadmeComparison = {
  path: string;
  before: string | null;
  after: string;
  /** Why the repository's current README could not be compared (a sentence for the member). The draft in `after` is still the stored one. */
  unavailable?: string;
};

export function signReadmePreview(runId: string, preview: ReadmeComparison): string {
  return createHmac("sha256", getSessionSecret())
    .update(JSON.stringify(["launch-kit-readme", runId, preview.path, preview.before, preview.after]))
    .digest("hex");
}

/**
 * The README the run wrote beside the one in the repository now, for the diff on the run page. Null when there is no draft.
 * The repository is checked first; when it is no longer usable, or GitHub cannot be reached, only the
 * stored draft comes back with the reason in `unavailable`, and `before: null` then does not mean a new file. Only a
 * confirmed 404 from GitHub means the repository has no README.
 */
export async function loadReadmeComparison(db: DbOrTx, client: GithubClient | null, run: AgentRun, artifacts: ArtifactView[]): Promise<ReadmeComparison | null> {
  const after = artifacts.find((a) => a.type === "readme")?.text;
  const options = run.options?.launchKit;
  if (!after || !options) return null;
  const draft = (unavailable: string): ReadmeComparison => ({ path: "README.md", before: null, after, unavailable });
  if (!client) return draft("GitHub is unavailable. You can still review the stored draft.");
  try {
    const access = await checkRepoAccess(db, client, run.userId, options);
    if (access.problem !== null) return draft(`The repository can no longer be used: ${access.problem}`);
    if (access.repo.defaultBranch !== options.branch) return draft(retargetNote(options, access.repo.defaultBranch));
    const current = await client.getReadme(options.installationId, options.repo, options.branch);
    const path = readmeTarget(current?.path);
    return { path, before: current?.text ?? null, after: placeDemoLink(after, path) };
  } catch {
    return draft("GitHub could not be reached, so the README in the repository cannot be compared right now. Reload the page in a moment.");
  }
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
 * The claim on a run's pull request while it is being opened is `pending:<time it was taken>`. A claim older than this was
 * left by a request that died, and the next attempt takes it over: opening a pull request can be repeated safely because
 * the branch is fixed per run and GitHub's side reuses what is there (lib/github/app.ts).
 */
const CLAIM_MS = 10 * 60_000;
const PENDING = "pending";

/** True for the claim a pull request action holds while it works, which is not a pull request address. */
export const isPendingPr = (prUrl: string | null | undefined): boolean => prUrl === PENDING || Boolean(prUrl?.startsWith(`${PENDING}:`));

const claimExpired = (claim: string, now: number) => claim === PENDING || now - (Number(claim.split(":")[1]) || 0) >= CLAIM_MS;

/**
 * Opens the pull request for a finished Launch Kit run, once, after the member asks: a branch with the new README (and the
 * demo GIF the README points to) against the default branch. The app's own installation token does the writing; the
 * sandbox never held one. The repository is checked with GitHub first, and nothing is written when the GIF the README
 * points to cannot be read: removing a link the member approved is not ours to do.
 */
export async function openLaunchKitPullRequest(
  db: Db,
  client: GithubClient | null,
  userId: string,
  runId: string,
  fetchFile: FetchArtifact = fetchArtifact,
  request: { now?: number; approval?: string } = {},
): Promise<{ url: string }> {
  const now = request.now ?? Date.now();
  if (!client) throw new UserError("Launch Kit is not available yet.", "unavailable");
  const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId)));
  const options = run?.options?.launchKit;
  if (!run || run.agent !== "launch_kit" || !options) throw new UserError("That run was not found.", "not_found");
  if (run.status !== "done") throw new UserError("The run has not finished.", "invalid");
  if (run.prUrl && !isPendingPr(run.prUrl)) return { url: run.prUrl };
  if (run.prUrl && !claimExpired(run.prUrl, now)) throw new UserError("The pull request is already being opened.", "conflict");
  const artifacts = await loadArtifacts(db, run.id);
  const readme = artifacts.find((a) => a.type === "readme")?.text;
  if (!readme) throw new UserError("This run did not write a README.", "invalid");

  const claim = `${PENDING}:${now}:${randomUUID()}`;
  const hasClaim = and(eq(agentRuns.id, run.id), eq(agentRuns.prUrl, claim));
  const [claimed] = await db
    .update(agentRuns)
    .set({ prUrl: claim })
    .where(and(eq(agentRuns.id, run.id), run.prUrl === null ? isNull(agentRuns.prUrl) : eq(agentRuns.prUrl, run.prUrl)))
    .returning({ id: agentRuns.id });
  if (!claimed) throw new UserError("The pull request is already being opened.", "conflict");
  try {
    const unavailable = () => new UserError("GitHub could not be reached, so the pull request was not opened. Reload the run page and try again.", "unavailable");
    const access = await checkRepoAccess(db, client, userId, options).catch(() => { throw unavailable(); });
    if (access.problem !== null) throw new UserError(`The pull request was not opened. ${access.problem}`, "invalid");
    if (access.repo.defaultBranch !== options.branch) {
      await regenerateOnNewBranch(db, run, options, access.repo);
      throw new UserError(`The pull request was not opened. ${retargetNote({ ...options, regeneratedAs: "queued" }, access.repo.defaultBranch)}`, "conflict");
    }
    const branch = `pn/launch-kit-${run.id.slice(0, 8)}`;
    if (run.prUrl) {
      const recovered = await client.findOpenPullRequest?.({ installationId: options.installationId, repo: options.repo, baseBranch: options.branch, branch });
      if (recovered) {
        await db.update(agentRuns).set({ prUrl: recovered.url }).where(hasClaim);
        return { url: recovered.url };
      }
    }
    const current = await client.getReadme(options.installationId, options.repo, options.branch).catch(() => { throw unavailable(); });
    const readmePath = readmeTarget(current?.path);
    const after = placeDemoLink(readme, readmePath);
    if (request.approval !== undefined) {
      const expected = signReadmePreview(run.id, { path: readmePath, before: current?.text ?? null, after });
      if (!/^[a-f0-9]{64}$/.test(request.approval) || !timingSafeEqual(Buffer.from(request.approval, "hex"), Buffer.from(expected, "hex"))) {
        throw new UserError("Reload the run page and review the current README preview before opening the pull request.", "conflict");
      }
    }
    const files: { path: string; content: Buffer | string }[] = [{ path: readmePath, content: after }];
    if (readme.includes(DEMO_GIF_PATH)) {
      const gif = artifacts.find((a) => a.type === "gif");
      if (!gif) throw new UserError("The README points to a demo GIF that this run did not make. Run Launch Kit again.", "invalid");
      const file = await fetchFile(run, gif.name);
      if (!file) throw new UserError("The demo GIF is no longer stored (files are kept 30 days), so the pull request was not opened. Run Launch Kit again.", "invalid");
      files.push({ path: DEMO_GIF_PATH, content: file.bytes });
    }
    const pull = await client.openPullRequest({
      installationId: options.installationId,
      repo: options.repo,
      baseBranch: options.branch,
      branch,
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
    await db.update(agentRuns).set({ prUrl: pull.url }).where(hasClaim);
    return { url: pull.url };
  } catch (err) {
    await db.update(agentRuns).set({ prUrl: null }).where(hasClaim);
    throw err;
  }
}
