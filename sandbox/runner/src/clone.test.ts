import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertCloneUrl, assertHasFiles, CloneError, cloneRepository, confirmRepositoryPublic, fetchRecentHistory, gitAuthEnv, RepositoryChanged } from "./clone";
import { runCommand, type CommandRunner } from "./exec";

const TOKEN = "ghs-1234567890abcdefTOKEN1";
const URL_OK = "https://github.com/ada/study-timer.git";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "pn-clone-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("assertCloneUrl", () => {
  it("accepts only https://github.com/<repo>.git for the repo it was given", () => {
    expect(() => assertCloneUrl("ada/study-timer", URL_OK)).not.toThrow();
  });

  it.each([
    ["http", "http://github.com/ada/study-timer.git"],
    ["another host", "https://gitlab.com/ada/study-timer.git"],
    ["a look alike host", "https://github.com.evil.test/ada/study-timer.git"],
    ["a user and password", "https://x:y@github.com/ada/study-timer.git"],
    ["ssh", "git@github.com:ada/study-timer.git"],
    ["a file path", "/srv/repos/study-timer"],
    ["a file URL", "file:///srv/repos/study-timer"],
    ["no .git", "https://github.com/ada/study-timer"],
    ["a query", "https://github.com/ada/study-timer.git?x=1"],
    ["another repository", "https://github.com/eve/other.git"],
    ["an option for git", "--upload-pack=touch /tmp/x"],
  ])("refuses %s", (_name, url) => {
    expect(() => assertCloneUrl("ada/study-timer", url)).toThrow(CloneError);
  });

  it("refuses a repo name that is only dots", () => {
    expect(() => assertCloneUrl("ada/..", "https://github.com/ada/...git")).toThrow(CloneError);
  });
});

describe("gitAuthEnv", () => {
  it("puts the token in the environment of git, for github.com only, and nowhere else", () => {
    const env = gitAuthEnv(TOKEN, false, { PATH: "/bin", HOME: "/home/u", PN_RUN_TOKEN: "run", OTHER: "x" });
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraHeader");
    expect(env.GIT_CONFIG_VALUE_0).toBe(`Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`);
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GIT_ALLOW_PROTOCOL).toBe("https");
    expect(env).not.toHaveProperty("PN_RUN_TOKEN");
    expect(env).not.toHaveProperty("OTHER");
    expect(Object.values(env).some((v) => v?.includes(TOKEN))).toBe(false);
  });

  it("allows file URLs only when asked, for the local source of a test", () => {
    expect(gitAuthEnv(TOKEN, true).GIT_ALLOW_PROTOCOL).toBe("https:file");
  });
});

describe("fetchRecentHistory", () => {
  const DAY = 24 * 3600_000;
  const NOW = Date.UTC(2026, 10, 18, 12);

  function makeSource(commits: number, daysAgo: (i: number) => number): string {
    const source = path.join(dir, "source");
    mkdirSync(source);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: source });
    const stream = Array.from({ length: commits }, (_, i) => {
      const when = `${Math.floor((NOW - daysAgo(i)) / 1000)} +0000`;
      return `commit refs/heads/main\nauthor t <t@t> ${when}\ncommitter t <t@t> ${when}\ndata 2\nc\n\n`;
    }).join("");
    execFileSync("git", ["fast-import", "--quiet", "--date-format=raw"], { cwd: source, input: stream });
    execFileSync("git", ["checkout", "-q", "main"], { cwd: source });
    return source;
  }
  const count = (cwd: string) => Number(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd }).toString().trim());
  const options = { branch: "main", token: TOKEN, secrets: [TOKEN] };

  it("brings in the commits the shallow clone left out, so a repository with 120 commits in ten weeks is whole", async () => {
    const source = makeSource(120, (i) => (119 - i) * 0.5 * DAY);
    const dest = path.join(dir, "repo");
    await cloneRepository({ repo: "ada/study-timer", branch: "main", cloneUrl: URL_OK, token: TOKEN, secrets: [TOKEN], dest, exec: runCommand, localSource: source });
    expect(count(dest)).toBe(100);
    expect(await fetchRecentHistory({ ...options, repoDir: dest, since: new Date(NOW - 70 * DAY), exec: runCommand, localSource: true })).toBe(true);
    expect(count(dest)).toBe(120);
  });

  it("answers false, and leaves the clone as it was, when no commit is that recent", async () => {
    const source = makeSource(5, (i) => (200 + i) * DAY);
    const dest = path.join(dir, "repo");
    await cloneRepository({ repo: "ada/study-timer", branch: "main", cloneUrl: URL_OK, token: TOKEN, secrets: [TOKEN], dest, exec: runCommand, localSource: source });
    expect(await fetchRecentHistory({ ...options, repoDir: dest, since: new Date(NOW - 70 * DAY), exec: runCommand, localSource: true })).toBe(false);
    expect(count(dest)).toBe(5);
  });

  it("fetches with the command line settings that make git run nothing from the project and keep origin where it was (#1)", async () => {
    const calls: string[] = [];
    const exec: CommandRunner = async (command) => {
      calls.push(command);
      return { code: 0, output: "", timedOut: false };
    };
    await fetchRecentHistory({ ...options, repoDir: dir, since: new Date(NOW), exec, remoteUrl: "https://github.com/ada/study-timer.git" });
    expect(calls[0]).toContain("'-c' 'core.hooksPath=/dev/null'");
    expect(calls[0]).toContain("'-c' 'core.fsmonitor=false'");
    expect(calls[0]).toContain("'-c' 'remote.origin.url=https://github.com/ada/study-timer.git'");
    expect(calls[0].indexOf("'-c'")).toBeLessThan(calls[0].indexOf("'fetch'"));
  });

  it("puts the token in git's environment only, and says a failure in a plain sentence that never holds the token", async () => {
    const calls: Array<{ command: string; env?: NodeJS.ProcessEnv }> = [];
    const exec: CommandRunner = async (command, o) => {
      calls.push({ command, env: o.env });
      return { code: 128, output: `fatal: unable to access 'https://x-access-token:${TOKEN}@github.com/'`, timedOut: false };
    };
    const err = (await fetchRecentHistory({ ...options, repoDir: dir, since: new Date(NOW), exec }).catch((e: unknown) => e)) as CloneError;
    expect(err).toBeInstanceOf(CloneError);
    expect(err.message).toBe("The commit history could not be read.");
    expect(calls[0].command).toContain("'--shallow-since=2026-11-18T12:00:00.000Z'");
    expect(calls[0].command).not.toContain(TOKEN);
    expect(calls[0].env?.GIT_CONFIG_VALUE_0).toContain("Basic ");
    const slow = (await fetchRecentHistory({ ...options, repoDir: dir, since: new Date(NOW), exec: async () => ({ code: 1, output: "", timedOut: true }) }).catch((e: unknown) => e)) as CloneError;
    expect(slow.message).toMatch(/took too long/);
  });
});

describe("confirmRepositoryPublic (#7)", () => {
  const check = { repo: "ada/study-timer", repoId: 7, token: TOKEN };
  const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
    (async () => new Response(JSON.stringify(body), { status, headers })) as unknown as typeof fetch;
  const publicRepo = { id: 7, full_name: "ada/study-timer", private: false };

  it("asks GitHub for the repository with the run's token, without following a redirect", async () => {
    const seen: { url: string; auth: string | null; redirect: string | undefined }[] = [];
    const fetchSpy = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
      return new Response(JSON.stringify(publicRepo));
    }) as unknown as typeof fetch;
    await expect(confirmRepositoryPublic({ ...check, fetch: fetchSpy })).resolves.toBeUndefined();
    expect(seen).toEqual([{ url: "https://api.github.com/repos/ada/study-timer", auth: `Bearer ${TOKEN}`, redirect: "manual" }]);
  });

  it.each([
    ["made private", answer(200, { ...publicRepo, private: true })],
    ["no longer shared with the app (404)", answer(404)],
    ["no longer shared with the app (403)", answer(403)],
    ["the token revoked (401)", answer(401)],
    ["renamed or moved (a redirect)", answer(301)],
    ["renamed (another full name)", answer(200, { ...publicRepo, full_name: "ada/renamed" })],
    ["deleted and made again (another id)", answer(200, { ...publicRepo, id: 8 })],
    ["answered with something that is not a repository", answer(200, "nope")],
  ])("stops the run when the repository was %s", async (_name, fetch) => {
    const err = (await confirmRepositoryPublic({ ...check, fetch }).catch((e: unknown) => e)) as CloneError;
    expect(err).toBeInstanceOf(RepositoryChanged);
    expect(err.retryable).toBe(false);
    expect(err.message).not.toContain(TOKEN);
  });

  it.each([
    ["a server error", answer(500)],
    ["a rate limit (429)", answer(429)],
    ["a rate limit (403 with none left)", answer(403, {}, { "x-ratelimit-remaining": "0" })],
    ["no answer at all", (async () => { throw new Error("offline"); }) as unknown as typeof fetch],
  ])("does not read on %s, and says it can be retried", async (_name, fetch) => {
    const err = (await confirmRepositoryPublic({ ...check, fetch }).catch((e: unknown) => e)) as CloneError;
    expect(err).toBeInstanceOf(CloneError);
    expect(err).not.toBeInstanceOf(RepositoryChanged);
    expect(err.retryable).toBe(true);
  });

  it("refuses a name that is not owner/name before asking anything", async () => {
    let asked = false;
    const stub = (async () => { asked = true; return new Response("{}"); }) as unknown as typeof fetch;
    await expect(confirmRepositoryPublic({ ...check, repo: "ada/study/timer", fetch: stub })).rejects.toThrow(/not one this run may read/);
    expect(asked).toBe(false);
  });

  it("runs before git on a clone and on the history fetch, and git never starts when it throws", async () => {
    const order: string[] = [];
    const exec: CommandRunner = async (command) => {
      order.push("git " + command.split(" ")[1]);
      return { code: 0, output: "", timedOut: false };
    };
    const confirm = async () => void order.push("confirm");
    await cloneRepository({ repo: "ada/study-timer", branch: "main", cloneUrl: URL_OK, token: TOKEN, secrets: [TOKEN], dest: path.join(dir, "repo"), exec, confirm });
    await fetchRecentHistory({ branch: "main", token: TOKEN, secrets: [TOKEN], repoDir: dir, since: new Date(), exec, confirm });
    expect(order).toEqual(["confirm", "git 'clone'", "confirm", "git '-c'"]);

    let ran = false;
    const stop = async () => { throw new RepositoryChanged("gone"); };
    const never: CommandRunner = async () => { ran = true; return { code: 0, output: "", timedOut: false }; };
    await expect(cloneRepository({ repo: "ada/study-timer", branch: "main", cloneUrl: URL_OK, token: TOKEN, secrets: [TOKEN], dest: path.join(dir, "repo2"), exec: never, confirm: stop })).rejects.toBeInstanceOf(RepositoryChanged);
    await expect(fetchRecentHistory({ branch: "main", token: TOKEN, secrets: [TOKEN], repoDir: dir, since: new Date(), exec: never, confirm: stop })).rejects.toBeInstanceOf(RepositoryChanged);
    expect(ran).toBe(false);
  });
});

describe("cloneRepository", () => {
  const options = { repo: "ada/study-timer", branch: "main", cloneUrl: URL_OK, token: TOKEN, secrets: [TOKEN] };

  it("runs a shallow single branch clone with the token in the environment and not in the command", async () => {
    const calls: Array<{ command: string; env?: NodeJS.ProcessEnv }> = [];
    const exec: CommandRunner = async (command, o) => {
      calls.push({ command, env: o.env });
      return { code: 0, output: "", timedOut: false };
    };
    await cloneRepository({ ...options, dest: path.join(dir, "repo"), exec });
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toContain("'--depth' '100'");
    expect(calls[0].command).toContain("'--single-branch'");
    expect(calls[0].command).toContain("'--branch' 'main'");
    expect(calls[0].command).toContain(URL_OK);
    expect(calls[0].command).not.toContain(TOKEN);
    expect(calls[0].command).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
    expect(calls[0].env?.GIT_CONFIG_VALUE_0).toContain("Basic ");
  });

  it("refuses a clone URL that is not the repository on github.com before it runs anything", async () => {
    let ran = false;
    const exec: CommandRunner = async () => {
      ran = true;
      return { code: 0, output: "", timedOut: false };
    };
    await expect(cloneRepository({ ...options, cloneUrl: "https://evil.test/ada/study-timer.git", dest: path.join(dir, "repo"), exec })).rejects.toThrow(/not one this run may read/);
    expect(ran).toBe(false);
  });

  it.each([
    ["a missing or private repository", `remote: Repository not found.\nfatal: repository '${URL_OK}' not found`, /could not be read/, false],
    ["a rejected token", `fatal: Authentication failed for 'https://x-access-token:${TOKEN}@github.com/ada/study-timer.git'`, /could not be read/, false],
    ["a missing branch", "warning: Could not find remote branch main to clone.\nfatal: Remote branch main not found in upstream origin", /branch main was not found/, false],
    ["anything else", "fatal: unable to access: Could not resolve host", /could not be cloned/, true],
  ])("answers %s with a plain sentence that never holds the token", async (_name, stderr, message, retryable) => {
    const exec: CommandRunner = async () => ({ code: 128, output: stderr, timedOut: false });
    const err = (await cloneRepository({ ...options, dest: path.join(dir, "repo"), exec }).then(
      () => null,
      (e: unknown) => e,
    )) as CloneError | null;
    expect(err).toBeInstanceOf(CloneError);
    expect(err!.message).toMatch(message);
    expect(err!.retryable).toBe(retryable);
    expect(err!.message).not.toContain(TOKEN);
  });

  it("answers a timeout as retryable", async () => {
    const err = (await cloneRepository({ ...options, dest: path.join(dir, "repo"), exec: async () => ({ code: 1, output: "", timedOut: true }) }).catch((e: unknown) => e)) as CloneError;
    expect(err.message).toMatch(/took too long/);
    expect(err.retryable).toBe(true);
  });

  it("clones a real local repository, shallow, and leaves the token out of .git/config", async () => {
    const source = path.join(dir, "source");
    mkdirSync(source);
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git(source, "init", "-q", "-b", "main");
    for (let i = 0; i < 3; i++) {
      writeFileSync(path.join(source, "a.txt"), `${i}`);
      git(source, "add", ".");
      git(source, "commit", "-q", "-m", `c${i}`);
    }
    const dest = path.join(dir, "repo");
    await cloneRepository({ ...options, dest, exec: runCommand, localSource: source });
    expect(readFileSync(path.join(dest, "a.txt"), "utf8")).toBe("2");
    expect(readFileSync(path.join(dest, ".git", "config"), "utf8")).not.toContain(TOKEN);
    await expect(assertHasFiles(dest, runCommand)).resolves.toBeUndefined();
  });

  it("says so when the branch of a local repository has no commits", async () => {
    const source = path.join(dir, "empty");
    mkdirSync(source);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: source });
    const err = (await cloneRepository({ ...options, dest: path.join(dir, "repo"), exec: runCommand, localSource: source }).catch((e: unknown) => e)) as CloneError;
    expect(err).toBeInstanceOf(CloneError);
    expect(err.message).toMatch(/was not found, or the repository has no files/);
  });
});
