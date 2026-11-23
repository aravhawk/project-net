import { access } from "node:fs/promises";
import path from "node:path";
import { shellJoin } from "../../../lib/agents/sandbox/shell";
import { memberEnv } from "./env";
import { scrubText } from "./scrub";
import type { CommandRunner } from "./exec";

export const CLONE_DEPTH = 100;
const CLONE_TIMEOUT_MS = 2 * 60_000;

/** A clone failure with a sentence for the member. */
export class CloneError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
  }
}

/** The repository changed since the run was queued (made private, no longer shared with the app, renamed, moved or replaced), so the run stops instead of reading it. */
export class RepositoryChanged extends CloneError {
  constructor(message: string) {
    super(message, false);
  }
}

const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.+$)[A-Za-z0-9._-]+$/;

/** The only address a Launch Kit run may clone: the repository it was given, on github.com, over https. */
export function assertCloneUrl(repo: string, cloneUrl: string): void {
  if (cloneUrl !== `https://github.com/${repo}.git` || !REPO_PATTERN.test(repo)) {
    throw new CloneError("The repository address is not one this run may read.", false);
  }
}

export type RepositoryCheck = { repo: string; repoId: number; token: string; fetch?: typeof fetch; timeoutMs?: number };

/**
 * Asks GitHub, with the run's own repository token, whether the repository is still public, still shared with the app, still
 * under this name and still the repository the run was queued for. An installation can keep reading a repository for a while
 * after its owner makes it private, so what was true when the run was queued proves nothing about the read: this runs right
 * before each git command that carries the token. A repository that is no longer readable that way throws a
 * `RepositoryChanged`. No answer is not a yes: an outage or a rate limit throws a `CloneError` that can be retried.
 */
export async function confirmRepositoryPublic(o: RepositoryCheck): Promise<void> {
  if (!REPO_PATTERN.test(o.repo)) throw new CloneError("The repository address is not one this run may read.", false);
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`https://api.github.com/repos/${o.repo}`, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${o.token}`, "x-github-api-version": "2022-11-28", "user-agent": "projectnet-runner" },
      redirect: "manual",
      signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
    });
  } catch {
    throw new CloneError("GitHub did not answer, so the repository could not be checked before it was read. Try again in a few minutes.");
  }
  if (res.status >= 300 && res.status < 400) throw new RepositoryChanged("The repository was renamed or moved, so Launch Kit stopped before reading it.");
  const rateLimited = res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0");
  if (!rateLimited && (res.status === 401 || res.status === 403 || res.status === 404)) {
    throw new RepositoryChanged("The repository is no longer shared with Project Network or is no longer public, so Launch Kit stopped before reading it.");
  }
  if (!res.ok) throw new CloneError("GitHub could not confirm the repository before it was read. Try again in a few minutes.");
  const now = (await res.json().catch(() => null)) as { id?: unknown; full_name?: unknown; private?: unknown } | null;
  if (!now || now.private !== false || now.id !== o.repoId || typeof now.full_name !== "string" || now.full_name.toLowerCase() !== o.repo.toLowerCase()) {
    throw new RepositoryChanged("The repository is no longer public, or is no longer the one this run was started for, so Launch Kit stopped before reading it.");
  }
}

/**
 * Git reads the token from its environment (GIT_CONFIG_COUNT and friends), so it is in no argument, in no file and not in
 * .git/config. The header is scoped to github.com, so it is never sent to another host.
 */
export function gitAuthEnv(token: string, allowFile = false, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    PATH: base.PATH,
    HOME: base.HOME,
    LANG: base.LANG,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: allowFile ? "https:file" : "https",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}

export type CloneOptions = {
  repo: string;
  branch: string;
  cloneUrl: string;
  token: string;
  dest: string;
  exec: CommandRunner;
  /** Called right before git is started, with the token in its environment: it throws when the repository can no longer be read (`confirmRepositoryPublic`). */
  confirm?: () => Promise<void>;
  /** A local path to clone instead of GitHub. For tests only: the address rule above is still checked first. */
  localSource?: string;
  /** Secrets to remove from anything said about a failure. */
  secrets: readonly string[];
};

/** A shallow clone of one branch into `dest`. Throws a `CloneError` whose message is safe to show. */
export async function cloneRepository(o: CloneOptions): Promise<void> {
  assertCloneUrl(o.repo, o.cloneUrl);
  await o.confirm?.();
  const source = o.localSource ? `file://${path.resolve(o.localSource)}` : o.cloneUrl;
  const command = shellJoin(["git", "clone", "--depth", String(CLONE_DEPTH), "--single-branch", "--no-tags", "--branch", o.branch, "--", source, o.dest]);
  const result = await o.exec(command, { cwd: path.dirname(o.dest), env: gitAuthEnv(o.token, Boolean(o.localSource)), timeoutMs: CLONE_TIMEOUT_MS });
  if (result.code === 0) return;
  const said = scrubText(result.output, o.secrets);
  if (result.timedOut) throw new CloneError("Reading the repository took too long. Try again in a few minutes.");
  if (/Remote branch .* not found/i.test(said)) throw new CloneError(`The branch ${o.branch} was not found, or the repository has no files yet.`, false);
  if (/not found|404|403|could not read|authentication|denied/i.test(said)) throw new CloneError("The repository could not be read. Check that the Project Network app is installed on it.", false);
  throw new CloneError("The repository could not be cloned. Try again in a few minutes.");
}

export type HistoryOptions = {
  branch: string;
  token: string;
  repoDir: string;
  /** Every commit made at or after this moment is brought into the clone. */
  since: Date;
  exec: CommandRunner;
  /** Called right before git is started, with the token in its environment: it throws when the repository can no longer be read (`confirmRepositoryPublic`). */
  confirm?: () => Promise<void>;
  /** True when the clone came from a local path, whose file address git must then be allowed to use. For tests only. */
  localSource?: boolean;
  /** The address of `origin`, set on the command line so a changed .git/config cannot send the fetch (and its token) elsewhere. */
  remoteUrl?: string;
  timeoutMs?: number;
  secrets: readonly string[];
};

/**
 * Settings that make git run nothing from the repository: the project may have been changed by the model's commands and by
 * project code since the clone, and this fetch carries the repository token. The command line wins over .git/config.
 */
export const GIT_NO_PROJECT_CODE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "http.proxy=", "-c", "http.sslVerify=true"] as const;

/**
 * The clone is shallow, so it can hold fewer commits than a period the chart claims to show. This deepens it to the
 * start of that period. Answers false when the branch has no commit that recent (git refuses such a request), which
 * means the period is empty; throws a `CloneError` when the history could not be fetched.
 */
export async function fetchRecentHistory(o: HistoryOptions): Promise<boolean> {
  await o.confirm?.();
  const command = shellJoin(["git", ...GIT_NO_PROJECT_CODE, ...(o.remoteUrl ? ["-c", `remote.origin.url=${o.remoteUrl}`] : []), "fetch", `--shallow-since=${o.since.toISOString()}`, "--no-tags", "origin", o.branch]);
  const result = await o.exec(command, { cwd: o.repoDir, env: gitAuthEnv(o.token, Boolean(o.localSource)), timeoutMs: o.timeoutMs ?? CLONE_TIMEOUT_MS });
  if (result.code === 0) return true;
  const said = scrubText(result.output, o.secrets);
  if (/no commits selected for shallow requests/i.test(said)) return false;
  throw new CloneError(result.timedOut ? "Reading the commit history took too long." : "The commit history could not be read.");
}

/** Throws when the clone has no files, which a branch of an empty repository can be. */
export async function assertHasFiles(repoDir: string, exec: CommandRunner): Promise<void> {
  await access(path.join(repoDir, ".git"));
  const result = await exec("git ls-files | head -n 1", { cwd: repoDir, env: memberEnv(), timeoutMs: 20_000 });
  if (result.code !== 0 || !result.output.trim()) throw new CloneError("The repository has no files yet, so there is nothing to read.", false);
}
