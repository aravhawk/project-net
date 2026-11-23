import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { appJwt, createGithubClient, normalizePrivateKey } from "./app";
import { createInstallState, verifyInstallState } from "./app-routes";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const config = { appId: "123", slug: "project-net-test", privateKey, clientId: "cid", clientSecret: "secret" };

type Call = { url: string; method: string; auth: string | null; body: unknown };
function mockFetch(routes: Record<string, (call: Call) => { status?: number; body?: unknown }>) {
  const calls: Call[] = [];
  const impl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = { url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const key = `${call.method} ${url.replace("https://api.github.com", "").replace(/\?.*$/, "")}`;
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ message: "unmocked " + key }), { status: 500 });
    const { status = 200, body = {} } = route(call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  return { calls, fetch: impl as unknown as typeof fetch };
}

describe("appJwt", () => {
  it("is a ten minute RS256 token for the app id that the public key verifies", () => {
    const jwt = appJwt("123", privateKey, 1_700_000_000);
    const [head, body, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toEqual({ iat: 1_700_000_000 - 60, exp: 1_700_000_000 + 540, iss: "123" });
    expect(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("accepts a key whose newlines were written as backslash n", () => {
    const flat = privateKey.replace(/\n/g, "\\n");
    expect(() => appJwt("123", flat)).not.toThrow();
  });
});

describe("normalizePrivateKey", () => {
  const pkcs1 = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const signsWith = (pem: string, keys = { privateKey, publicKey }) => {
    const jwt = appJwt("123", pem, 1_700_000_000);
    const [head, body, signature] = jwt.split(".");
    return createVerify("RSA-SHA256").update(`${head}.${body}`).verify(keys.publicKey, Buffer.from(signature, "base64url"));
  };

  it("leaves a proper PEM alone, apart from its final newline", () => {
    expect(normalizePrivateKey(privateKey)).toBe(privateKey.trim() + "\n");
  });

  it.each([
    ["surrounding whitespace", (k: string) => `  \n\t${k}\n  `],
    ["backslash n written as two characters", (k: string) => k.replace(/\n/g, "\\n")],
    ["backslash n and surrounding whitespace", (k: string) => ` ${k.trim().replace(/\n/g, "\\n")} `],
    ["a single line with spaces where the line breaks were", (k: string) => k.trim().replace(/\n/g, " ")],
    ["a single line with spaces and a leading space", (k: string) => ` ${k.trim().replace(/\n/g, " ")}`],
    ["Windows line breaks", (k: string) => k.replace(/\n/g, "\r\n")],
  ])("rebuilds a key pasted with %s into the original PEM", (_name, mangle) => {
    const fixed = normalizePrivateKey(mangle(privateKey));
    expect(fixed).toBe(privateKey.trim() + "\n");
    expect(signsWith(mangle(privateKey))).toBe(true);
  });

  it("writes the body in 64 character lines and keeps an RSA PRIVATE KEY header", () => {
    const fixed = normalizePrivateKey(pkcs1.privateKey.trim().replace(/\n/g, " "));
    const lines = fixed.trim().split("\n");
    expect(lines[0]).toBe("-----BEGIN RSA PRIVATE KEY-----");
    expect(lines.at(-1)).toBe("-----END RSA PRIVATE KEY-----");
    expect(lines.slice(1, -2).every((l) => l.length === 64)).toBe(true);
    expect(signsWith(pkcs1.privateKey.trim().replace(/\n/g, " "), pkcs1)).toBe(true);
  });

  it("passes text that is not a PEM through trimmed, so the error stays Node's own", () => {
    expect(normalizePrivateKey("  not a key  ")).toBe("not a key");
  });
});

describe("install state", () => {
  it("belongs to the member who started it and expires", () => {
    const { state, cookie } = createInstallState("u1", 1_000_000);
    expect(verifyInstallState({ cookie, state, userId: "u1", now: 1_000_000 + 60_000 })).toBe(true);
    expect(verifyInstallState({ cookie, state, userId: "u2", now: 1_000_000 + 60_000 })).toBe(false);
    expect(verifyInstallState({ cookie, state: "other", userId: "u1", now: 1_000_000 + 60_000 })).toBe(false);
    expect(verifyInstallState({ cookie, state, userId: "u1", now: 1_000_000 + 11 * 60_000 })).toBe(false);
    expect(verifyInstallState({ cookie: cookie.replace(/.$/, "x"), state, userId: "u1", now: 1_000_000 })).toBe(false);
    expect(verifyInstallState({ cookie: undefined, state, userId: "u1" })).toBe(false);
  });
});

describe("completeInstall", () => {
  const oauth = (token: string | null) => async () => new Response(JSON.stringify(token ? { access_token: token } : { error: "bad_verification_code" }), { status: 200 });
  const withOauth = (token: string | null, routes: Parameters<typeof mockFetch>[0]) => {
    const api = mockFetch(routes);
    const doFetch = (async (input: string | URL | Request, init?: RequestInit) => (String(input).startsWith("https://github.com/login/oauth") ? oauth(token)() : api.fetch(input, init))) as typeof fetch;
    return { client: createGithubClient(config, doFetch), calls: api.calls };
  };

  it("returns the account when the installation is the member's own", async () => {
    const { client } = withOauth("ghu_x", {
      "GET /user": () => ({ body: { login: "Priya" } }),
      "GET /user/installations": () => ({ body: { installations: [{ id: 7, account: { login: "priya", type: "User" } }] } }),
    });
    expect(await client.completeInstall({ code: "c", installationId: 7 })).toEqual({ accountLogin: "priya" });
  });

  it("refuses an installation id that is not in the member's list, and organization installs", async () => {
    const own = withOauth("ghu_x", {
      "GET /user": () => ({ body: { login: "priya" } }),
      "GET /user/installations": () => ({ body: { installations: [{ id: 7, account: { login: "priya", type: "User" } }] } }),
    });
    await expect(own.client.completeInstall({ code: "c", installationId: 99 })).rejects.toThrow("does not belong");
    const org = withOauth("ghu_x", {
      "GET /user": () => ({ body: { login: "priya" } }),
      "GET /user/installations": () => ({ body: { installations: [{ id: 8, account: { login: "robotics-club", type: "Organization" } }] } }),
    });
    await expect(org.client.completeInstall({ code: "c", installationId: 8 })).rejects.toThrow("your own GitHub account");
  });

  it("refuses a code GitHub rejects", async () => {
    const { client } = withOauth(null, {});
    await expect(client.completeInstall({ code: "bad", installationId: 7 })).rejects.toThrow("did not confirm who you are");
  });
});

describe("uninstall", () => {
  it.each([204, 404])("confirms removal on HTTP %i", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    await expect(createGithubClient(config, fetcher).uninstall(17)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith("https://api.github.com/app/installations/17", expect.objectContaining({ method: "DELETE" }));
  });

  it.each([401, 403, 500])("keeps removal pending on HTTP %i", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    await expect(createGithubClient(config, fetcher).uninstall(17)).rejects.toMatchObject({ code: "unavailable" });
  });

  it("checks for an actual removal when GitHub only accepts the request", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const client = createGithubClient(config, fetcher);
    await expect(client.uninstall(17)).rejects.toMatchObject({ code: "unavailable" });
    await expect(client.uninstall(17)).resolves.toBeUndefined();
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(["DELETE", "GET", "DELETE", "GET"]);
  });
});

describe("repositories and tokens", () => {
  const tokenRoute = (call: Call) => ({ status: 201, body: { token: "ghs_" + JSON.stringify(call.body).length, expires_at: "2026-11-19T10:00:00Z" } });

  it("lists the shared repositories, newest push first, with a read only token", async () => {
    const api = mockFetch({
      "POST /app/installations/5/access_tokens": tokenRoute,
      "GET /installation/repositories": () => ({
        body: {
          repositories: [
            { full_name: "priya/old", name: "old", owner: { login: "priya" }, description: null, private: false, fork: false, archived: false, default_branch: "main", pushed_at: "2025-01-01T00:00:00Z", html_url: "https://github.com/priya/old" },
            { full_name: "priya/new", name: "new", owner: { login: "priya" }, description: "x", private: true, fork: false, archived: false, default_branch: "trunk", pushed_at: "2026-01-01T00:00:00Z", html_url: "https://github.com/priya/new" },
          ],
        },
      }),
    });
    const repos = await createGithubClient(config, api.fetch).listRepos(5);
    expect(repos.map((r) => r.fullName)).toEqual(["priya/new", "priya/old"]);
    expect(repos[0]).toMatchObject({ isPrivate: true, defaultBranch: "trunk", owner: "priya" });
    expect(api.calls[0].body).toEqual({ permissions: { contents: "read" } });
    expect(api.calls[0].auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(api.calls[1].auth).toMatch(/^Bearer ghs_/);
  });

  it("lists every page of shared repositories, past the fifth (#44)", async () => {
    const repo = (n: number) => ({ id: n, full_name: `priya/r${n}`, name: `r${n}`, owner: { login: "priya" }, description: null, private: false, fork: false, archived: false, default_branch: "main", pushed_at: null, html_url: "https://github.com/priya/r" + n });
    const api = mockFetch({
      "POST /app/installations/5/access_tokens": tokenRoute,
      "GET /installation/repositories": (call) => {
        const page = Number(new URL(call.url).searchParams.get("page"));
        const count = page < 8 ? 100 : 37;
        return { body: { repositories: Array.from({ length: count }, (_, i) => repo(page * 1000 + i)) } };
      },
    });
    const repos = await createGithubClient(config, api.fetch).listRepos(5);
    expect(repos).toHaveLength(7 * 100 + 37);
    expect(api.calls.filter((c) => c.url.includes("/installation/repositories"))).toHaveLength(8);
  });

  it("answers null when the repository has no README and the text when it does", async () => {
    const missing = mockFetch({ "POST /app/installations/5/access_tokens": tokenRoute, "GET /repos/priya/a/readme": () => ({ status: 404 }) });
    expect(await createGithubClient(config, missing.fetch).getReadme(5, "priya/a", "main")).toBeNull();
    const found = mockFetch({
      "POST /app/installations/5/access_tokens": tokenRoute,
      "GET /repos/priya/a/readme": () => ({ body: { path: "readme.md", encoding: "base64", content: Buffer.from("# hi").toString("base64") } }),
    });
    expect(await createGithubClient(config, found.fetch).getReadme(5, "priya/a", "main")).toEqual({ path: "readme.md", text: "# hi" });
  });

  describe("listCommits and readToken (#7)", () => {
    const repoBody = (over: Record<string, unknown> = {}) => ({ id: 7, full_name: "priya/study-timer", name: "study-timer", owner: { login: "priya" }, private: false, fork: false, archived: false, default_branch: "main", description: null, pushed_at: null, html_url: "https://github.com/priya/study-timer", ...over });
    const commit = (sha: string, login: string | null) => ({ sha, html_url: "https://github.com/priya/study-timer/commit/" + sha, author: login ? { login } : null, commit: { message: "Add " + sha + "\n\nbody", author: { date: "2026-11-03T10:00:00Z" } } });
    const routes = (repo: () => { status?: number; body?: unknown }) => ({
      "POST /app/installations/5/access_tokens": tokenRoute,
      "GET /repos/priya/study-timer": repo,
      "GET /repos/priya/study-timer/commits": () => ({ body: [commit("a1", "priya"), commit("b2", "someone"), commit("c3", null)] }),
    });
    const order = (api: { calls: { url: string }[] }) => api.calls.map((c) => new URL(c.url).pathname);

    it("asks only for the account's own commits and drops any other author's, reading with the installation token", async () => {
      const api = mockFetch(routes(() => ({ body: repoBody() })));
      const list = await createGithubClient(config, api.fetch).listCommits(5, "priya/study-timer", 10, "Priya");
      expect(list.map((c) => c.sha)).toEqual(["a1"]);
      expect(list[0].message).toBe("Add a1");
      expect(api.calls.at(-1)?.url).toContain("author=Priya");
      expect(api.calls.at(-1)?.auth).toMatch(/^Bearer ghs_/);
    });

    it("asks GitHub again, with the token, right before the commits are read", async () => {
      const api = mockFetch(routes(() => ({ body: repoBody() })));
      await createGithubClient(config, api.fetch).listCommits(5, "priya/study-timer", 10, "priya");
      expect(order(api)).toEqual(["/app/installations/5/access_tokens", "/repos/priya/study-timer", "/repos/priya/study-timer/commits"]);
    });

    it("reads nothing when the repository became private, was renamed, is now someone else's, or is no longer shared", async () => {
      for (const body of [repoBody({ private: true }), repoBody({ full_name: "priya/renamed" }), repoBody({ owner: { login: "other" } })]) {
        const api = mockFetch(routes(() => ({ body })));
        expect(await createGithubClient(config, api.fetch).listCommits(5, "priya/study-timer", 10, "priya")).toEqual([]);
        expect(api.calls.some((c) => c.url.includes("/commits"))).toBe(false);
      }
      const gone = mockFetch(routes(() => ({ status: 404 })));
      expect(await createGithubClient(config, gone.fetch).listCommits(5, "priya/study-timer", 10, "priya")).toEqual([]);
      const unshared = mockFetch({ "POST /app/installations/5/access_tokens": () => ({ status: 422, body: {} }) });
      expect(await createGithubClient(config, unshared.fetch).listCommits(5, "priya/study-timer", 10, "priya")).toEqual([]);
      expect(unshared.calls).toHaveLength(1);
    });

    it("does not follow a redirect to another repository", async () => {
      const api = mockFetch(routes(() => ({ status: 301, body: {} })));
      expect(await createGithubClient(config, api.fetch).listCommits(5, "priya/study-timer", 10, "priya")).toEqual([]);
      expect(api.calls.some((c) => c.url.includes("/commits"))).toBe(false);
    });

    it("hands out a token for one repository with contents read only, after confirming with that token that it is public", async () => {
      const api = mockFetch(routes(() => ({ body: repoBody() })));
      const result = await createGithubClient(config, api.fetch).readToken(5, "priya/study-timer");
      expect(result).toMatchObject({ expiresAt: "2026-11-19T10:00:00Z", repo: { id: 7, fullName: "priya/study-timer", isPrivate: false, defaultBranch: "main" } });
      expect(api.calls[0].body).toEqual({ repositories: ["study-timer"], permissions: { contents: "read" } });
      expect(order(api)).toEqual(["/app/installations/5/access_tokens", "/repos/priya/study-timer"]);
      expect(api.calls[1].auth).toBe("Bearer " + result!.token);
    });

    it("hands out no token when the repository turned private after it was checked, was renamed or moved, or is no longer shared", async () => {
      for (const response of [{ body: repoBody({ private: true }) }, { body: repoBody({ full_name: "priya/renamed" }) }, { status: 301, body: {} }, { status: 404 }]) {
        const api = mockFetch(routes(() => response));
        expect(await createGithubClient(config, api.fetch).readToken(5, "priya/study-timer")).toBeNull();
      }
      const unshared = mockFetch({ "POST /app/installations/5/access_tokens": () => ({ status: 422, body: {} }) });
      expect(await createGithubClient(config, unshared.fetch).readToken(5, "priya/study-timer")).toBeNull();
    });
  });

  it("explains a refused request without exposing GitHub's own message", async () => {
    const api = mockFetch({ "POST /app/installations/5/access_tokens": () => ({ status: 403, body: { message: "secret detail" } }) });
    await expect(createGithubClient(config, api.fetch).getReadme(5, "priya/a", "main")).rejects.toThrow("Reconnect GitHub");
  });

  it("does not use an unreadable or failed response as proof the repository has no README", async () => {
    for (const response of [{ status: 500 }, { body: { path: "README.md", encoding: "none" } }]) {
      const api = mockFetch({ "POST /app/installations/5/access_tokens": tokenRoute, "GET /repos/priya/a/readme": () => response });
      await expect(createGithubClient(config, api.fetch).getReadme(5, "priya/a", "main")).rejects.toMatchObject({ code: "unavailable" });
    }
  });
});

describe("openPullRequest", () => {
  it("creates a branch, commits each file and opens the pull request with a write token for that repository", async () => {
    const puts: { path: string; body: Record<string, unknown> }[] = [];
    const api = mockFetch({
      "POST /app/installations/5/access_tokens": (call) => ({ status: 201, body: { token: "ghs_write", expires_at: "2026-11-19T10:00:00Z", requested: call.body } }),
      "GET /repos/priya/a/pulls": () => ({ body: [] }),
      "GET /repos/priya/a/git/ref/heads/pn/launch-kit-abcd1234": () => ({ status: 404 }),
      "GET /repos/priya/a/git/ref/heads/main": () => ({ body: { object: { sha: "abc" } } }),
      "POST /repos/priya/a/git/refs": () => ({ status: 201 }),
      "GET /repos/priya/a/contents/README.md": () => ({ body: { sha: "old-sha" } }),
      "GET /repos/priya/a/contents/docs/demo.gif": () => ({ status: 404 }),
      "PUT /repos/priya/a/contents/README.md": (call) => (puts.push({ path: "README.md", body: call.body as Record<string, unknown> }), { status: 200 }),
      "PUT /repos/priya/a/contents/docs/demo.gif": (call) => (puts.push({ path: "docs/demo.gif", body: call.body as Record<string, unknown> }), { status: 201 }),
      "POST /repos/priya/a/pulls": () => ({ status: 201, body: { html_url: "https://github.com/priya/a/pull/9", number: 9 } }),
    });
    const result = await createGithubClient(config, api.fetch).openPullRequest({
      installationId: 5,
      repo: "priya/a",
      baseBranch: "main",
      branch: "pn/launch-kit-abcd1234",
      title: "Rewrite the README",
      body: "body",
      commitMessage: "msg",
      files: [
        { path: "README.md", content: "# new" },
        { path: "docs/demo.gif", content: Buffer.from([1, 2, 3]) },
      ],
    });
    expect(result).toEqual({ url: "https://github.com/priya/a/pull/9", number: 9 });
    expect(api.calls[0].body).toEqual({ repositories: ["a"], permissions: { contents: "write", pull_requests: "write" } });
    expect(api.calls.find((c) => c.url.endsWith("/git/refs"))?.body).toEqual({ ref: "refs/heads/pn/launch-kit-abcd1234", sha: "abc" });
    expect(puts[0].body).toMatchObject({ branch: "pn/launch-kit-abcd1234", sha: "old-sha", content: Buffer.from("# new").toString("base64") });
    expect(puts[1].body.sha).toBeUndefined();
    expect(puts[1].body.content).toBe(Buffer.from([1, 2, 3]).toString("base64"));
    expect(api.calls.at(-1)?.body).toMatchObject({ head: "pn/launch-kit-abcd1234", base: "main", title: "Rewrite the README" });
  });

  describe("when an earlier attempt got partway", () => {
    const input = {
      installationId: 5,
      repo: "priya/a",
      baseBranch: "main",
      branch: "pn/launch-kit-abcd1234",
      title: "Rewrite the README",
      body: "body",
      commitMessage: "msg",
      files: [
        { path: "README.md", content: "# new" },
        { path: "docs/demo.gif", content: Buffer.from([1, 2, 3]) },
      ],
    };

    /** A small stateful GitHub: refs, files on the branch and pull requests persist between calls, and a chosen request fails once. */
    function stateful(failOnce: string[]) {
      const refs = new Set<string>(["main"]);
      const files = new Map<string, string>();
      const pulls: { html_url: string; number: number; head: string }[] = [];
      const failures = new Set(failOnce);
      const fail = (key: string) => (failures.delete(key) ? { status: 500 } : null);
      const routes: Parameters<typeof mockFetch>[0] = {
        "POST /app/installations/5/access_tokens": () => ({ status: 201, body: { token: "write-token", expires_at: "2026-11-19T10:00:00Z" } }),
        "GET /repos/priya/a/pulls": (call) => {
          const head = new URL(call.url).searchParams.get("head");
          return { body: pulls.filter((p) => head === `priya:${p.head}`) };
        },
        "GET /repos/priya/a/git/ref/heads/main": () => ({ body: { object: { sha: "abc" } } }),
        "GET /repos/priya/a/git/ref/heads/pn/launch-kit-abcd1234": () => (refs.has("pn/launch-kit-abcd1234") ? { body: { object: { sha: "abc" } } } : { status: 404 }),
        "POST /repos/priya/a/git/refs": (call) => {
          const ref = (call.body as { ref: string }).ref.replace("refs/heads/", "");
          if (refs.has(ref)) return { status: 422, body: { message: "Reference already exists" } };
          refs.add(ref);
          return { status: 201 };
        },
        "GET /repos/priya/a/contents/README.md": () => (files.has("README.md") ? { body: { sha: "s1", encoding: "base64", content: Buffer.from(files.get("README.md")!).toString("base64") } } : { status: 404 }),
        "GET /repos/priya/a/contents/docs/demo.gif": () => (files.has("docs/demo.gif") ? { body: { sha: "s2", encoding: "base64", content: Buffer.from(files.get("docs/demo.gif")!, "latin1").toString("base64") } } : { status: 404 }),
        "PUT /repos/priya/a/contents/README.md": (call) => fail("PUT README.md") ?? (files.set("README.md", Buffer.from((call.body as { content: string }).content, "base64").toString()), { status: 201 }),
        "PUT /repos/priya/a/contents/docs/demo.gif": (call) => fail("PUT demo.gif") ?? (files.set("docs/demo.gif", Buffer.from((call.body as { content: string }).content, "base64").toString("latin1")), { status: 201 }),
        "POST /repos/priya/a/pulls": (call) => {
          const lost = failures.delete("POST pulls response lost");
          const pull = { html_url: "https://github.com/priya/a/pull/9", number: 9, head: (call.body as { head: string }).head };
          pulls.push(pull);
          return lost ? { status: 500 } : { status: 201, body: pull };
        },
      };
      return { api: mockFetch(routes), refs, files, pulls };
    }

    it("goes on from the branch it already made when a file write failed", async () => {
      const world = stateful(["PUT README.md"]);
      const client = createGithubClient(config, world.api.fetch);
      await expect(client.openPullRequest(input)).rejects.toThrow("right now");
      expect(world.refs.has("pn/launch-kit-abcd1234")).toBe(true);
      expect(world.pulls).toEqual([]);

      expect(await client.openPullRequest(input)).toEqual({ url: "https://github.com/priya/a/pull/9", number: 9 });
      expect([...world.files.keys()].sort()).toEqual(["README.md", "docs/demo.gif"]);
      expect(world.api.calls.filter((c) => c.method === "POST" && c.url.endsWith("/git/refs"))).toHaveLength(1);
    });

    it("finds the pull request an earlier attempt opened when its answer was lost, and opens no second one", async () => {
      const world = stateful(["POST pulls response lost"]);
      const client = createGithubClient(config, world.api.fetch);
      await expect(client.openPullRequest(input)).rejects.toThrow("right now");
      expect(world.pulls).toHaveLength(1);

      expect(await client.openPullRequest(input)).toEqual({ url: "https://github.com/priya/a/pull/9", number: 9 });
      expect(world.pulls).toHaveLength(1);
      expect(world.api.calls.filter((c) => c.method === "PUT")).toHaveLength(2);
    });

    it("does not commit again a file the branch already holds with the same content", async () => {
      const world = stateful(["PUT demo.gif"]);
      const client = createGithubClient(config, world.api.fetch);
      await expect(client.openPullRequest(input)).rejects.toThrow();
      await client.openPullRequest(input);
      const puts = world.api.calls.filter((c) => c.method === "PUT").map((c) => c.url.split("/contents/")[1]);
      expect(puts).toEqual(["README.md", "docs/demo.gif", "docs/demo.gif"]);
    });
  });
});

describe("getRepo", () => {
  it("reads one repository with a token for that repository, and answers null when it is gone", async () => {
    const api = mockFetch({
      "POST /app/installations/5/access_tokens": () => ({ status: 201, body: { token: "read-token", expires_at: "2026-11-19T10:00:00Z" } }),
      "GET /repos/priya/a": () => ({ body: { id: 17, full_name: "priya/a", name: "a", owner: { login: "priya" }, description: null, private: true, fork: false, archived: false, default_branch: "trunk", pushed_at: null, html_url: "https://github.com/priya/a" } }),
      "GET /repos/priya/gone": () => ({ status: 404 }),
    });
    const client = createGithubClient(config, api.fetch);
    expect(await client.getRepo(5, "priya/a")).toMatchObject({ id: 17, fullName: "priya/a", isPrivate: true, defaultBranch: "trunk", owner: "priya" });
    expect(api.calls[0].body).toEqual({ repositories: ["a"], permissions: { contents: "read" } });
    expect(await client.getRepo(5, "priya/gone")).toBeNull();
  });

  it("answers null for a repository the installation does not share, so a chosen name can be checked directly (#44)", async () => {
    const api = mockFetch({ "POST /app/installations/5/access_tokens": () => ({ status: 422, body: { message: "repositories not accessible" } }) });
    expect(await createGithubClient(config, api.fetch).getRepo(5, "priya/unshared")).toBeNull();
    expect(api.calls.some((c) => c.url.includes("/repos/"))).toBe(false);
  });
});
