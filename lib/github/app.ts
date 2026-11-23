import "server-only";
import { createSign } from "node:crypto";
import { devAuthEnabled, isProductionRuntime } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { fakeGithubClient } from "./fake";

/**
 * The PN GitHub App, which members install on their own account to let Launch Kit read a public repository and open a
 * README pull request. Only the app server holds the private key. The sandbox gets, at most, a token that reads one
 * repository; every write goes through `openPullRequest` here, after the member clicks the button.
 */
export type GithubAppMode = "live" | "fake" | "off";

const KEYS = ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET"] as const;

export function githubAppMode(): GithubAppMode {
  if (KEYS.every((k) => process.env[k]?.trim())) return "live";
  return !isProductionRuntime && devAuthEnabled ? "fake" : "off";
}

export type GithubRepo = {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  fork: boolean;
  archived: boolean;
  defaultBranch: string;
  pushedAt: string | null;
  htmlUrl: string;
};

export type GithubCommit = { sha: string; message: string; date: string; url: string };

/** Why Launch Kit cannot use a repository, in a sentence for the member, or null when it can: public, owned by the account, not a fork, not archived. */
export function repoProblem(repo: GithubRepo, account: string): string | null {
  if (repo.owner.toLowerCase() !== account.toLowerCase()) return "It belongs to someone else.";
  if (repo.isPrivate) return "It is private. Launch Kit sends code to the model makers, so it only reads public repositories.";
  if (repo.fork) return "It is a fork.";
  if (repo.archived) return "It is archived.";
  return null;
}

type ApiRepo = {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  default_branch: string;
  pushed_at: string | null;
  html_url: string;
};

const toRepo = (r: ApiRepo): GithubRepo => ({
  id: r.id,
  fullName: r.full_name,
  owner: r.owner.login,
  name: r.name,
  description: r.description,
  isPrivate: r.private,
  fork: r.fork,
  archived: r.archived,
  defaultBranch: r.default_branch,
  pushedAt: r.pushed_at,
  htmlUrl: r.html_url,
});

export type PullRequestInput = {
  installationId: number;
  repo: string;
  baseBranch: string;
  branch: string;
  title: string;
  body: string;
  commitMessage: string;
  files: { path: string; content: Buffer | string }[];
};

export type GithubClient = {
  /** Where the member goes to install the app (or change which repositories it can see), carrying `state` back to the callback. */
  installUrl(state: string): string;
  /** Checks that the person who came back from GitHub owns `installationId`, and returns the account it is installed on. */
  completeInstall(input: { code: string; installationId: number }): Promise<{ accountLogin: string }>;
  listRepos(installationId: number): Promise<GithubRepo[]>;
  /** One repository as GitHub describes it now, or null when the installation does not (or no longer does) have access to it. */
  getRepo(installationId: number, repo: string): Promise<GithubRepo | null>;
  /** The README of the default branch: its path and text, or null when the repository has none. */
  getReadme(installationId: number, repo: string, ref: string): Promise<{ path: string; text: string } | null>;
  /**
   * The latest commits on the default branch, newest first: first line of the message, date and address. Read with the
   * installation's token, but only after asking GitHub again, with that token and just before the read, whether the repository
   * is still shared with the app, still public and still under that name. Given `author` (a GitHub login), only that account's
   * own commits, and only while the repository is still owned by that account. Nothing when any of that no longer holds.
   */
  listCommits(installationId: number, repo: string, limit: number, author?: string): Promise<GithubCommit[]>;
  /**
   * A token that can read the contents of this one repository, for the sandbox's clone and history fetch, handed out only
   * after asking GitHub again, with the new token, whether the repository is still shared with the app, still public and
   * still under that name. Null when it is not. The repository comes back as GitHub described it in that same answer.
   */
  readToken(installationId: number, repo: string): Promise<{ token: string; expiresAt: string; repo: GithubRepo } | null>;
  findOpenPullRequest?(input: Pick<PullRequestInput, "installationId" | "repo" | "branch" | "baseBranch">): Promise<{ url: string; number: number } | null>;
  openPullRequest(input: PullRequestInput): Promise<{ url: string; number: number }>;
  /** Removes the installation from the member's account. Resolves when GitHub confirms or says it is already gone (404), and throws otherwise so the caller can retry. */
  uninstall(installationId: number): Promise<void>;
};

type Fetch = typeof fetch;
const API = "https://api.github.com";
/** A hundred repositories a page: ten thousand is more than any installation shares, and a runaway answer still stops. */
const MAX_REPO_PAGES = 100;

function problem(status: number, what: string): UserError {
  if (status === 401 || status === 403) return new UserError(`GitHub did not allow ${what}. Reconnect GitHub and try again.`, "unavailable");
  if (status === 404) return new UserError(`GitHub could not find ${what}. It may have been removed or is no longer shared with Project Network.`, "invalid");
  return new UserError(`GitHub could not ${what} right now. Try again in a moment.`, "unavailable");
}

const b64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

/** A GitHub App JSON web token, good for ten minutes, signed with the app's private key. */
/**
 * Turns the `GITHUB_APP_PRIVATE_KEY` value into a PEM Node accepts. The key is pasted into a dashboard, so it may arrive with
 * surrounding whitespace, with `\n` typed as two characters instead of line breaks, or flattened onto one line with spaces
 * where the line breaks were. Node refuses all three (ERR_OSSL_UNSUPPORTED), so the header, the base64 body and the footer
 * are rebuilt into a PEM with 64 character lines.
 */
export function normalizePrivateKey(raw: string): string {
  const text = raw.trim().replace(/\\n/g, "\n");
  const pem = /^(-----BEGIN [A-Z ]+-----)([\s\S]*?)(-----END [A-Z ]+-----)$/.exec(text);
  if (!pem) return text;
  const body = pem[2].replace(/\s+/g, "");
  return `${pem[1]}\n${body.match(/.{1,64}/g)?.join("\n") ?? ""}\n${pem[3]}\n`;
}

export function appJwt(appId: string, privateKey: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: appId }));
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(normalizePrivateKey(privateKey));
  return `${head}.${body}.${b64url(signature)}`;
}

export type GithubAppConfig = { appId: string; slug: string; privateKey: string; clientId: string; clientSecret: string };

export function createGithubClient(config: GithubAppConfig, doFetch: Fetch = fetch): GithubClient {
  const call = async (path: string, auth: string, init: { method?: string; body?: unknown; redirect?: RequestRedirect; tolerate?: number[] } = {}, what = "that request"): Promise<Response> => {
    const res = await doFetch(path.startsWith("http") ? path : `${API}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${auth}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "projectnet-launch-kit",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: init.redirect,
    });
    if (!res.ok && res.status !== 404 && !init.tolerate?.includes(res.status)) throw problem(res.status, what);
    return res;
  };
  const json = async <T>(path: string, auth: string, init?: { method?: string; body?: unknown; redirect?: RequestRedirect }, what?: string): Promise<T> => {
    const res = await call(path, auth, init, what);
    if (!res.ok) throw problem(res.status, what ?? "that request");
    return (await res.json()) as T;
  };

  const installationToken = async (installationId: number, scope: { repositories?: string[]; permissions: Record<string, "read" | "write"> }) => {
    const jwt = appJwt(config.appId, config.privateKey);
    return json<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      jwt,
      { method: "POST", body: scope },
      "a connection to your repositories",
    );
  };

  /** A token that reads one repository, or null when the installation does not (or no longer does) have access to it: GitHub answers 422 or 404 to a token for a repository outside the installation. */
  const repoToken = async (installationId: number, repo: string): Promise<{ token: string; expires_at: string } | null> => {
    const minted = await call(
      `/app/installations/${installationId}/access_tokens`,
      appJwt(config.appId, config.privateKey),
      { method: "POST", body: { repositories: [repo.split("/")[1]], permissions: { contents: "read" } }, tolerate: [422] },
      "a connection to your repositories",
    );
    return minted.ok ? ((await minted.json()) as { token: string; expires_at: string }) : null;
  };

  /** What GitHub says about the repository to the token, or null when it is gone, moved (a redirect is not followed), or answered with anything but 200. */
  const confirmedRepo = async (repo: string, token: string): Promise<ApiRepo | null> => {
    const res = await call(`/repos/${repo}`, token, { redirect: "manual", tolerate: [301, 302, 307, 308] }, "the repository");
    if (!res.ok) return null;
    const now = (await res.json()) as ApiRepo;
    return now.full_name.toLowerCase() === repo.toLowerCase() ? now : null;
  };

  const findOpen = async ({ repo, branch, baseBranch }: Pick<PullRequestInput, "repo" | "branch" | "baseBranch">, token: string) => {
    const owner = repo.split("/")[0];
    const [open] = await json<{ html_url: string; number: number }[]>(
      `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(baseBranch)}`,
      token,
      undefined,
      "the pull request",
    );
    return open ? { url: open.html_url, number: open.number } : null;
  };

  return {
    installUrl: (state) => `https://github.com/apps/${config.slug}/installations/new?state=${encodeURIComponent(state)}`,

    async completeInstall({ code, installationId }) {
      const exchange = await doFetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", "user-agent": "projectnet-launch-kit" },
        body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code }),
      });
      const granted = (await exchange.json().catch(() => ({}))) as { access_token?: string };
      if (!exchange.ok || !granted.access_token) throw new UserError("GitHub did not confirm who you are. Start again.", "invalid");
      const user = granted.access_token;
      const me = await json<{ login: string }>("/user", user, undefined, "your account");
      for (let page = 1; page <= 5; page += 1) {
        const batch = await json<{ installations: { id: number; account: { login: string; type: string } | null }[] }>(
          `/user/installations?per_page=100&page=${page}`,
          user,
          undefined,
          "your installations",
        );
        const found = batch.installations.find((i) => i.id === installationId);
        if (found) {
          if (found.account?.type !== "User" || found.account.login.toLowerCase() !== me.login.toLowerCase()) {
            throw new UserError("Install Project Network on your own GitHub account. Organization installs are not supported yet.", "invalid");
          }
          return { accountLogin: found.account.login };
        }
        if (batch.installations.length < 100) break;
      }
      throw new UserError("That installation does not belong to your GitHub account.", "forbidden");
    },

    async listRepos(installationId) {
      const { token } = await installationToken(installationId, { permissions: { contents: "read" } });
      const repos: GithubRepo[] = [];
      for (let page = 1; page <= MAX_REPO_PAGES; page += 1) {
        const batch = await json<{ repositories: ApiRepo[] }>(`/installation/repositories?per_page=100&page=${page}`, token, undefined, "your repositories");
        repos.push(...batch.repositories.map(toRepo));
        if (batch.repositories.length < 100) break;
      }
      return repos.sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
    },

    async getRepo(installationId, repo) {
      const minted = await repoToken(installationId, repo);
      if (!minted) return null;
      const res = await call(`/repos/${repo}`, minted.token, undefined, "the repository");
      return res.status === 404 ? null : toRepo((await res.json()) as ApiRepo);
    },

    async getReadme(installationId, repo, ref) {
      const { token } = await installationToken(installationId, { repositories: [repo.split("/")[1]], permissions: { contents: "read" } });
      const res = await call(`/repos/${repo}/readme?ref=${encodeURIComponent(ref)}`, token, undefined, "the README");
      if (res.status === 404) return null;
      const file = (await res.json()) as { path?: unknown; content?: unknown; encoding?: unknown } | null;
      if (typeof file?.path !== "string" || !file.path || typeof file.content !== "string" || (file.encoding !== "base64" && file.encoding !== "utf-8")) {
        throw new UserError("GitHub did not return readable README content.", "unavailable");
      }
      return { path: file.path, text: file.encoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content };
    },

    async listCommits(installationId, repo, limit, author) {
      const minted = await repoToken(installationId, repo);
      if (!minted) return [];
      const now = await confirmedRepo(repo, minted.token);
      if (!now || now.private || (author && now.owner.login.toLowerCase() !== author.toLowerCase())) return [];
      const query = `per_page=${Math.min(Math.max(limit, 1), 100)}${author ? `&author=${encodeURIComponent(author)}` : ""}`;
      const commits = await json<{ sha: string; html_url: string; author: { login: string } | null; commit: { message: string; author: { date: string } | null } }[]>(
        `/repos/${repo}/commits?${query}`,
        minted.token,
        { redirect: "manual" },
        "the commits",
      );
      return commits
        .filter((c) => !author || c.author?.login.toLowerCase() === author.toLowerCase())
        .map((c) => ({ sha: c.sha, message: c.commit.message.split("\n")[0], date: c.commit.author?.date ?? "", url: c.html_url }));
    },

    async readToken(installationId, repo) {
      const minted = await repoToken(installationId, repo);
      if (!minted) return null;
      const now = await confirmedRepo(repo, minted.token);
      if (!now || now.private) return null;
      return { token: minted.token, expiresAt: minted.expires_at, repo: toRepo(now) };
    },

    async findOpenPullRequest(input) {
      const { token } = await installationToken(input.installationId, { repositories: [input.repo.split("/")[1]], permissions: { pull_requests: "read" } });
      return findOpen(input, token);
    },

    /**
     * Safe to run again after a partial failure, since the branch name is fixed per run: it opens the pull request that is
     * already there, reuses the branch when it exists (adding commits only, never rewriting it) and skips files already
     * committed with the same content.
     */
    async openPullRequest(input) {
      const name = input.repo.split("/")[1];
      const { token } = await installationToken(input.installationId, { repositories: [name], permissions: { contents: "write", pull_requests: "write" } });
      const segments = (value: string) => value.split("/").map(encodeURIComponent).join("/");
      const open = await findOpen(input, token);
      if (open) return open;
      const branch = await call(`/repos/${input.repo}/git/ref/heads/${segments(input.branch)}`, token, undefined, "the branch");
      if (branch.status === 404) {
        const base = await json<{ object: { sha: string } }>(`/repos/${input.repo}/git/ref/heads/${segments(input.baseBranch)}`, token, undefined, "the default branch");
        await json(`/repos/${input.repo}/git/refs`, token, { method: "POST", body: { ref: `refs/heads/${input.branch}`, sha: base.object.sha } }, "a branch");
      }
      for (const file of input.files) {
        const path = segments(file.path);
        const existing = await call(`/repos/${input.repo}/contents/${path}?ref=${encodeURIComponent(input.branch)}`, token, undefined, "a file");
        const current = existing.ok ? ((await existing.json()) as { sha?: string; content?: string; encoding?: string }) : null;
        if (current?.encoding === "base64" && Buffer.from(current.content ?? "", "base64").equals(Buffer.from(file.content))) continue;
        const sha = current?.sha;
        await json(
          `/repos/${input.repo}/contents/${path}`,
          token,
          { method: "PUT", body: { message: input.commitMessage, content: Buffer.from(file.content).toString("base64"), branch: input.branch, ...(sha ? { sha } : {}) } },
          "a file",
        );
      }
      const pull = await json<{ html_url: string; number: number }>(
        `/repos/${input.repo}/pulls`,
        token,
        { method: "POST", body: { title: input.title, head: input.branch, base: input.baseBranch, body: input.body } },
        "a pull request",
      );
      return { url: pull.html_url, number: pull.number };
    },

    async uninstall(installationId) {
      const path = `/app/installations/${installationId}`;
      const jwt = appJwt(config.appId, config.privateKey);
      const res = await call(path, jwt, { method: "DELETE" }, "remove the installation");
      if (res.status === 204 || res.status === 404) return;
      if (res.status === 202 && (await call(path, jwt, {}, "check the installation")).status === 404) return;
      throw new UserError("GitHub has not confirmed the installation was removed yet.", "unavailable");
    },
  };
}

/** The client for this process: the real app when configured, a local stand-in in development, otherwise none. */
export function getGithubClient(): GithubClient | null {
  const mode = githubAppMode();
  if (mode === "fake") return fakeGithubClient();
  if (mode !== "live") return null;
  return createGithubClient({
    appId: process.env.GITHUB_APP_ID!.trim(),
    slug: process.env.GITHUB_APP_SLUG!.trim(),
    privateKey: process.env.GITHUB_APP_PRIVATE_KEY!,
    clientId: process.env.GITHUB_APP_CLIENT_ID!.trim(),
    clientSecret: process.env.GITHUB_APP_CLIENT_SECRET!.trim(),
  });
}
