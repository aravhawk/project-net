import { beforeEach, describe, expect, it } from "vitest";
import { signBody, signToken } from "../../../lib/agents/signing";
import { FakeR2 } from "./fake-r2";
import worker from "./index";
import { MAX_FILE_BYTES, MAX_FILES, MAX_SOURCE_BYTES, type Env } from "./types";

const SECRET = "test-secret";
const PATH_HOST = "https://apps.workers.test";
let bucket: FakeR2;

const pathEnv = (): Env => ({ APPS: bucket, APPS_MODE: "path", PN_APP_URL: "https://app.test/", AGENT_PROXY_SECRET: SECRET });
const subEnv = (): Env => ({ ...pathEnv(), APPS_MODE: "subdomain", APPS_DOMAIN: "pnapps.test" });

const run = (request: Request, env = pathEnv()) => worker.fetch(request, env);
const deployToken = (slug: string, ttl = 600) => signToken(SECRET, "deploy", slug, ttl);

async function put(slug: string, version: string, path: string, body: string | Uint8Array, init: { token?: string | null; host?: string; env?: Env; headers?: Record<string, string> } = {}) {
  const token = init.token === undefined ? await deployToken(slug) : init.token;
  const headers: Record<string, string> = { ...init.headers };
  if (token) headers.authorization = `Bearer ${token}`;
  return run(new Request(`${init.host ?? PATH_HOST}/_deploy/${slug}/${version}/${path}`, { method: "PUT", headers, body: body as BodyInit }), init.env);
}

async function commit(slug: string, version: string, files: unknown, init: { token?: string | null; host?: string; env?: Env } = {}) {
  const token = init.token === undefined ? await deployToken(slug) : init.token;
  return run(
    new Request(`${init.host ?? PATH_HOST}/_deploy/${slug}/${version}/commit`, {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: JSON.stringify({ files }),
    }),
    init.env,
  );
}

async function deploy(slug: string, version: string, files: Record<string, string>) {
  for (const [path, body] of Object.entries(files)) expect((await put(slug, version, path, body)).status).toBe(200);
  const res = await commit(slug, version, Object.keys(files).length);
  expect(res.status).toBe(200);
  return res;
}

async function signedDelete(slug: string, body = JSON.stringify({ slug }), tweak: (h: Record<string, string>) => void = () => {}, host = PATH_HOST) {
  const headers: Record<string, string> = { ...(await signBody(SECRET, body)) };
  tweak(headers);
  return run(new Request(`${host}/_deploy/${slug}`, { method: "DELETE", headers, body }));
}

const get = (url: string, init?: RequestInit, env?: Env) => run(new Request(url, init), env);
const jsonOf = async (res: Response) => (await res.json()) as { error?: { code: string }; [k: string]: unknown };

beforeEach(() => {
  bucket = new FakeR2();
});

describe("deploy authentication", () => {
  it("requires a valid deploy token for the same slug", async () => {
    expect((await put("my-app", "v1", "index.html", "x", { token: null })).status).toBe(401);
    expect((await put("my-app", "v1", "index.html", "x", { token: "garbage" })).status).toBe(401);
    expect((await put("my-app", "v1", "index.html", "x", { token: await deployToken("my-app", -5) })).status).toBe(401);
    expect((await put("my-app", "v1", "index.html", "x", { token: await signToken(SECRET, "run", "my-app", 600) })).status).toBe(401);
    expect((await put("my-app", "v1", "index.html", "x", { token: await signToken("other-secret", "deploy", "my-app", 600) })).status).toBe(401);
    const other = await put("my-app", "v1", "index.html", "x", { token: await deployToken("other-app") });
    expect(other.status).toBe(403);
    expect((await jsonOf(other)).error?.code).toBe("wrong_app");
    expect(bucket.keys()).toEqual([]);
  });

  it("protects commit the same way", async () => {
    expect((await commit("my-app", "v1", 1, { token: null })).status).toBe(401);
    expect((await commit("my-app", "v1", 1, { token: await deployToken("other-app") })).status).toBe(403);
  });

  it("refuses a reserved or malformed slug even with a token for it", async () => {
    for (const slug of ["www", "send", "admin", "_deploy", "ab", "My-App", "lk-7c0b25a8111142228333444455556666"]) {
      const res = await put(slug, "v1", "index.html", "x", { token: await deployToken(slug) });
      expect(res.status).toBe(400);
      expect((await jsonOf(res)).error?.code).toBe("invalid_slug");
    }
  });

  it("refuses a bad version and the wrong method", async () => {
    expect((await put("my-app", ".hidden", "index.html", "x")).status).toBe(400);
    expect((await put("my-app", "a".repeat(65), "index.html", "x")).status).toBe(400);
    const wrong = await run(new Request(`${PATH_HOST}/_deploy/my-app/v1/index.html`, { method: "POST" }));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("PUT");
  });
});

describe("uploads", () => {
  it("stores a file under apps/<slug>/<version>/<path> with a content type", async () => {
    const res = await put("my-app", "v1", "assets/app.js", "console.log(1)");
    expect(res.status).toBe(200);
    expect(bucket.keys()).toEqual(["apps/my-app/v1/assets/app.js"]);
    expect(bucket.objects.get("apps/my-app/v1/assets/app.js")?.contentType).toBe("text/javascript; charset=utf-8");
  });

  it("normalises paths", async () => {
    await put("my-app", "v1", ".//a//./b%20c.txt", "x");
    expect(bucket.keys()).toEqual(["apps/my-app/v1/a/b c.txt"]);
  });

  it("accepts a file of exactly 2 MB and refuses 2 MB plus one", async () => {
    expect((await put("my-app", "v1", "ok.bin", new Uint8Array(MAX_FILE_BYTES))).status).toBe(200);
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    const streamed = await put("my-app", "v1", "big.bin", big);
    expect(streamed.status).toBe(413);
    expect((await jsonOf(streamed)).error?.code).toBe("file_too_large");
    expect(bucket.keys()).toEqual(["apps/my-app/v1/ok.bin"]);
  });

  it("refuses the 501st file but allows replacing an existing one", async () => {
    for (let i = 0; i < MAX_FILES; i++) await bucket.put(`apps/my-app/v1/f${i}.txt`, "x");
    const extra = await put("my-app", "v1", "extra.txt", "x");
    expect(extra.status).toBe(413);
    expect((await jsonOf(extra)).error?.code).toBe("too_many_files");
    expect((await put("my-app", "v1", "f0.txt", "changed")).status).toBe(200);
    expect(bucket.keys("apps/my-app/v1/")).toHaveLength(MAX_FILES);
  });

  it("refuses a version over 25 MB in total", async () => {
    for (let i = 0; i < 12; i++) expect((await put("my-app", "v1", `f${i}.bin`, new Uint8Array(MAX_FILE_BYTES))).status).toBe(200);
    expect((await put("my-app", "v1", "last.bin", new Uint8Array(1024 * 1024))).status).toBe(200);
    const res = await put("my-app", "v1", "one-more.bin", new Uint8Array(1));
    expect(res.status).toBe(413);
    expect((await jsonOf(res)).error?.code).toBe("version_too_large");
  });

  it("refuses path traversal in every encoding", async () => {
    for (const path of ["a%2f..%2f..%2fb.txt", "..%2fx.txt", "%2e%2e%2fx.txt", "a%5c..%5cb.txt", "a%00b.txt", "a%0ab.txt", "%2f", "", "%E0%A4%A"]) {
      const res = await put("my-app", "v1", path, "x");
      expect(res.status, path).toBe(400);
      expect((await jsonOf(res)).error?.code).toBe("invalid_path");
    }
    expect(bucket.keys()).toEqual([]);
  });

  it("cannot be steered into another app by dot segments in the URL", async () => {
    const res = await put("my-app", "v1", "../../other-app/v1/x.txt", "x");
    expect(res.status).toBe(403);
    expect(bucket.keys()).toEqual([]);
  });

  it("refuses to change the live version", async () => {
    await deploy("my-app", "v1", { "index.html": "one" });
    const res = await put("my-app", "v1", "index.html", "two");
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).error?.code).toBe("version_live");
  });
});

describe("commit", () => {
  it("writes live.json with version, files, bytes and deployedAt and returns the app address", async () => {
    await put("my-app", "v1", "index.html", "hello");
    await put("my-app", "v1", "a.css", "body{}");
    const res = await commit("my-app", "v1", 2);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({ ok: true, version: "v1", files: 2, bytes: 11, url: `${PATH_HOST}/my-app/` });
    const live = JSON.parse(new TextDecoder().decode(bucket.objects.get("apps/my-app/live.json")!.bytes));
    expect(live).toMatchObject({ version: "v1", files: 2, bytes: 11 });
    expect(Number.isNaN(Date.parse(live.deployedAt))).toBe(false);
  });

  it("returns the subdomain address in subdomain mode", async () => {
    await put("my-app", "v1", "index.html", "x", { host: "https://pnapps.test", env: subEnv() });
    const res = await commit("my-app", "v1", 1, { host: "https://pnapps.test", env: subEnv() });
    expect((await jsonOf(res)).url).toBe("https://my-app.pnapps.test/");
  });

  it("refuses a file count that does not match the upload and leaves nothing live", async () => {
    await put("my-app", "v1", "index.html", "x");
    const res = await commit("my-app", "v1", 2);
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).error?.code).toBe("commit_mismatch");
    expect(bucket.objects.has("apps/my-app/live.json")).toBe(false);
  });

  it("refuses commits for an empty version and bodies that are not a file count", async () => {
    expect((await commit("my-app", "v1", 0)).status).toBe(400);
    expect((await commit("my-app", "v1", "2")).status).toBe(400);
    expect((await commit("my-app", "v1", 1.5)).status).toBe(400);
    expect((await commit("my-app", "v1", 1)).status).toBe(409);
    const garbage = await run(new Request(`${PATH_HOST}/_deploy/my-app/v1/commit`, { method: "POST", headers: { authorization: `Bearer ${await deployToken("my-app")}` }, body: "{" }));
    expect(garbage.status).toBe(400);
  });

  it("keeps the new and the previous version and deletes the rest, paging through the listing", async () => {
    bucket = new FakeR2(2);
    await deploy("my-app", "v1", { "index.html": "1", "a.js": "1" });
    await deploy("my-app", "v2", { "index.html": "2", "b.js": "2" });
    expect(bucket.keys("apps/my-app/").filter((k) => k.includes("/v1/"))).toHaveLength(2);
    await put("my-app", "orphan", "index.html", "never committed");
    bucket.age(2 * 60 * 60 * 1000);
    await deploy("my-app", "v3", { "index.html": "3" });
    expect(bucket.keys("apps/my-app/")).toEqual(["apps/my-app/live.json", "apps/my-app/v2/b.js", "apps/my-app/v2/index.html", "apps/my-app/v3/index.html"]);
  });

  it("keeps versions younger than an hour, so a version being staged is never pruned", async () => {
    await deploy("my-app", "v1", { "index.html": "1" });
    await deploy("my-app", "v2", { "index.html": "2" });
    await put("my-app", "v3", "index.html", "staged");
    await deploy("my-app", "v4", { "index.html": "4" });
    expect(bucket.keys("apps/my-app/").map((k) => k.split("/")[2])).toEqual(["live.json", "v1", "v2", "v3", "v4"]);
    bucket.age(2 * 60 * 60 * 1000);
    await put("my-app", "v5", "index.html", "staged");
    await deploy("my-app", "v6", { "index.html": "6" });
    expect(bucket.keys("apps/my-app/").map((k) => k.split("/")[2])).toEqual(["live.json", "v4", "v5", "v6"]);
  });

  it("lets two overlapping edits both commit, the second one finding its staged files intact", async () => {
    await deploy("my-app", "v1", { "index.html": "1" });
    bucket.age(2 * 60 * 60 * 1000);
    await put("my-app", "v2", "index.html", "2");
    await put("my-app", "v3", "index.html", "3");
    expect((await commit("my-app", "v2", 1)).status).toBe(200);
    expect((await commit("my-app", "v3", 1)).status).toBe(200);
    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toBe("3");
  });

  it("never prunes another app", async () => {
    await deploy("other-app", "v1", { "index.html": "o" });
    await deploy("my-app", "v1", { "index.html": "1" });
    await deploy("my-app", "v2", { "index.html": "2" });
    await deploy("my-app", "v3", { "index.html": "3" });
    expect(bucket.keys("apps/other-app/")).toEqual(["apps/other-app/live.json", "apps/other-app/v1/index.html"]);
  });
});

describe("delete", () => {
  it("removes every object of the app with a valid signature and leaves other apps", async () => {
    await deploy("my-app", "v1", { "index.html": "1" });
    await deploy("my-app", "v2", { "index.html": "2" });
    await deploy("my-appx", "v1", { "index.html": "x" });
    const res = await signedDelete("my-app");
    expect(res.status).toBe(200);
    expect(bucket.keys("apps/my-app/")).toEqual([]);
    expect(bucket.keys("apps/my-appx/").length).toBe(2);
    expect((await get(`${PATH_HOST}/my-app/`)).status).toBe(404);
  });

  it("refuses a missing, wrong or stale signature and a body for another slug", async () => {
    await deploy("my-app", "v1", { "index.html": "1" });
    expect((await signedDelete("my-app", undefined, (h) => delete h["x-pn-signature"])).status).toBe(401);
    expect((await signedDelete("my-app", undefined, (h) => (h["x-pn-signature"] = "00".repeat(32)))).status).toBe(401);
    expect((await signedDelete("my-app", undefined, (h) => (h["x-pn-timestamp"] = String(Date.now() - 10 * 60 * 1000)))).status).toBe(401);
    const forged = await run(new Request(`${PATH_HOST}/_deploy/my-app`, { method: "DELETE", headers: { authorization: `Bearer ${await deployToken("my-app")}` } }));
    expect(forged.status).toBe(401);
    expect((await signedDelete("my-app", JSON.stringify({ slug: "other-app" }))).status).toBe(400);
    expect((await signedDelete("my-app", "")).status).toBe(400);
    expect(bucket.keys("apps/my-app/").length).toBe(2);
  });

  it("uses DELETE only", async () => {
    const res = await run(new Request(`${PATH_HOST}/_deploy/my-app`, { method: "GET" }));
    expect(res.status).toBe(405);
  });

  it("batches deletes at 1000 keys", async () => {
    for (let i = 0; i < 1500; i++) await bucket.put(`apps/my-app/v1/f${i}`, "x");
    expect((await signedDelete("my-app")).status).toBe(200);
    expect(bucket.deleteBatches.every((b) => b.length <= 1000)).toBe(true);
    expect(bucket.keys("apps/my-app/")).toEqual([]);
  });
});

describe("serving in path mode", () => {
  beforeEach(async () => {
    await deploy("my-app", "v1", {
      "index.html": "<h1>home</h1>",
      "about/index.html": "<h1>about</h1>",
      "assets/app-4f9c2a7e.js": "console.log(1)",
      "assets/logo.svg": "<svg/>",
      "style.css": "body{}",
      "data.json": "{}",
      "pic.png": "png",
      "blob.unknown": "?",
    });
  });

  it("serves files with the right types and the required headers", async () => {
    const res = await get(`${PATH_HOST}/my-app/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>home</h1>");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors https://app.test");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBeNull();

    const types: Record<string, string> = {
      "style.css": "text/css; charset=utf-8",
      "data.json": "application/json; charset=utf-8",
      "pic.png": "image/png",
      "assets/app-4f9c2a7e.js": "text/javascript; charset=utf-8",
      "assets/logo.svg": "image/svg+xml",
      "blob.unknown": "application/octet-stream",
    };
    for (const [path, type] of Object.entries(types)) expect((await get(`${PATH_HOST}/my-app/${path}`)).headers.get("content-type"), path).toBe(type);
  });

  it("caches only files under assets as immutable", async () => {
    expect((await get(`${PATH_HOST}/my-app/assets/app-4f9c2a7e.js`)).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect((await get(`${PATH_HOST}/my-app/style.css`)).headers.get("cache-control")).toBe("public, max-age=60");
    expect((await get(`${PATH_HOST}/my-app/assets/missing`)).headers.get("cache-control")).not.toContain("immutable");
  });

  it("falls back to index.html for paths without an extension and 404s for missing files", async () => {
    const spa = await get(`${PATH_HOST}/my-app/projects/42`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toBe("<h1>home</h1>");
    expect(spa.headers.get("cache-control")).toBe("public, max-age=60");
    expect((await get(`${PATH_HOST}/my-app/missing.js`)).status).toBe(404);
    expect((await get(`${PATH_HOST}/my-app/assets/missing.css`)).status).toBe(404);
  });

  it("serves directory indexes before falling back", async () => {
    expect(await (await get(`${PATH_HOST}/my-app/about/`)).text()).toBe("<h1>about</h1>");
    expect(await (await get(`${PATH_HOST}/my-app/about`)).text()).toBe("<h1>about</h1>");
  });

  it("redirects a bare slug to the slash form so relative URLs resolve", async () => {
    const res = await get(`${PATH_HOST}/my-app?x=1`);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("/my-app/?x=1");
  });

  it("answers HEAD without a body and refuses other methods", async () => {
    const head = await get(`${PATH_HOST}/my-app/style.css`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("6");
    expect(await head.text()).toBe("");
    const post = await get(`${PATH_HOST}/my-app/`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("returns a plain 404 page with the security headers for an unknown or reserved slug", async () => {
    for (const path of ["/nope-app/", "/www/", "/admin/index.html", "/"]) {
      const res = await get(`${PATH_HOST}${path}`);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("frame-ancestors https://app.test");
    }
  });

  it("cannot read outside the live version through traversal or other apps", async () => {
    await deploy("other-app", "v1", { "index.html": "secret" });
    for (const path of ["/my-app/..%2f..%2fother-app/v1/index.html", "/my-app/%2e%2e%2f%2e%2e%2fother-app%2flive.json", "/my-app/a%5c..%5cb", "/my-app/live.json", "/my-app/v1/index.html"]) {
      const res = await get(`${PATH_HOST}${path}`);
      const text = await res.text();
      expect(text, path).not.toContain("secret");
      expect(text, path).not.toContain("\"version\"");
    }
  });

  it("switches to a new version at once after commit", async () => {
    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toBe("<h1>home</h1>");
    await deploy("my-app", "v2", { "index.html": "<h1>new</h1>" });
    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toBe("<h1>new</h1>");
    expect((await get(`${PATH_HOST}/my-app/style.css`)).status).toBe(404);
  });

  it("keeps the previous version's assets reachable, including chunks the old page never loaded, but not its pages", async () => {
    await deploy("my-app", "v2", { "index.html": "<script src=assets/old-1a2b3c4d.js>", "assets/old-1a2b3c4d.js": "old", "assets/lazy-9a8b7c6d.js": "lazy" });
    const html = await get(`${PATH_HOST}/my-app/`);
    expect(await html.text()).toContain("old-1a2b3c4d.js");
    await deploy("my-app", "v3", { "index.html": "<script src=assets/new-5e6f7a8b.js>", "assets/new-5e6f7a8b.js": "new" });

    const old = await get(`${PATH_HOST}/my-app/assets/old-1a2b3c4d.js`);
    expect(old.status).toBe(200);
    expect(await old.text()).toBe("old");
    expect(old.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await (await get(`${PATH_HOST}/my-app/assets/lazy-9a8b7c6d.js`)).text()).toBe("lazy");
    expect((await get(`${PATH_HOST}/my-app/assets/lazy-9a8b7c6d.js`, { method: "HEAD" })).status).toBe(200);
    expect(await (await get(`${PATH_HOST}/my-app/assets/new-5e6f7a8b.js`)).text()).toBe("new");

    expect((await get(`${PATH_HOST}/my-app/assets/never-existed.js`)).status).toBe(404);
    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toContain("new-5e6f7a8b.js");
    await deploy("my-app", "v4", { "index.html": "four" });
    expect((await get(`${PATH_HOST}/my-app/assets/old-1a2b3c4d.js`)).status).toBe(404);
  });

  it("keeps the predecessor and its assets when a commit is repeated for the live version", async () => {
    await deploy("my-app", "v2", { "index.html": "two", "assets/old-1a2b3c4d.js": "old" });
    await deploy("my-app", "v3", { "index.html": "three", "assets/new-5e6f7a8b.js": "new" });
    expect((await commit("my-app", "v3", 2)).status).toBe(200);
    expect((await commit("my-app", "v3", 2)).status).toBe(200);
    const live = JSON.parse(new TextDecoder().decode(bucket.objects.get("apps/my-app/live.json")!.bytes));
    expect(live).toMatchObject({ version: "v3", previous: "v2" });
    expect(await (await get(`${PATH_HOST}/my-app/assets/old-1a2b3c4d.js`)).text()).toBe("old");
  });

  it("answers 404 when live.json is corrupt or names a bad version", async () => {
    await bucket.put("apps/my-app/live.json", "{");
    expect((await get(`${PATH_HOST}/my-app/`)).status).toBe(404);
    await bucket.put("apps/my-app/live.json", JSON.stringify({ version: "../x" }));
    expect((await get(`${PATH_HOST}/my-app/`)).status).toBe(404);
  });

  it("falls back to a restrictive frame-ancestors when PN_APP_URL is not a URL", async () => {
    const res = await get(`${PATH_HOST}/my-app/`, undefined, { ...pathEnv(), PN_APP_URL: "not a url" });
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });
});

describe("serving in subdomain mode", () => {
  beforeEach(async () => {
    await deploy("my-app", "v1", { "index.html": "<h1>home</h1>", "assets/a-1b2c3d4e.js": "1" });
  });

  it("maps <slug>.<domain> to the app", async () => {
    const res = await get("https://my-app.pnapps.test/", undefined, subEnv());
    expect(await res.text()).toBe("<h1>home</h1>");
    expect((await get("https://MY-APP.pnapps.test/assets/a-1b2c3d4e.js", undefined, subEnv())).headers.get("cache-control")).toContain("immutable");
    expect((await get("https://my-app.pnapps.test/some/route", undefined, subEnv())).status).toBe(200);
  });

  it("404s for nested hosts, reserved slugs, unknown apps and hosts outside the domain", async () => {
    for (const host of ["a.my-app.pnapps.test", "lk-7c0b25a8111142228333444455556666.pnapps.test", "ghost-app.pnapps.test", "pnapps.test", "my-app.evil.test"]) {
      expect((await get(`https://${host}/`, undefined, subEnv())).status, host).toBe(404);
    }
  });

  it("sends reserved hosts on to their own origin untouched, so media.<domain> and www.<domain> keep working behind the wildcard route", async () => {
    const real = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: Request) => {
      seen.push(input.url);
      return new Response("from the origin", { status: 200 });
    }) as typeof fetch;
    try {
      for (const host of ["media.pnapps.test", "www.pnapps.test", "send.pnapps.test"]) {
        const res = await get(`https://${host}/m/x/full.webp?e=1`, undefined, subEnv());
        expect(await res.text(), host).toBe("from the origin");
      }
    } finally {
      globalThis.fetch = real;
    }
    expect(seen).toEqual(["https://media.pnapps.test/m/x/full.webp?e=1", "https://www.pnapps.test/m/x/full.webp?e=1", "https://send.pnapps.test/m/x/full.webp?e=1"]);
  });

  it("deploys through the apex or workers.dev host, never through an app's own host", async () => {
    const env = subEnv();
    expect((await put("new-app", "v1", "index.html", "x", { host: "https://pnapps.test", env })).status).toBe(200);
    expect((await put("new-app", "v1", "a.html", "x", { host: "https://apps.workers.test", env })).status).toBe(200);
    expect((await put("new-app", "v2", "index.html", "x", { host: "https://my-app.pnapps.test", env })).status).toBe(405);
    expect((await get("https://pnapps.test/new-app/", undefined, env)).status).toBe(404);
  });

  it("sends the address an app had in path mode on to its own address, keeping the path and query", async () => {
    const env = subEnv();
    for (const [path, to] of [
      ["/my-app/", "https://my-app.pnapps.test/"],
      ["/my-app", "https://my-app.pnapps.test/"],
      ["/my-app/assets/a.js?x=1", "https://my-app.pnapps.test/assets/a.js?x=1"],
    ]) {
      const res = await get(`https://apps.workers.test${path}`, undefined, env);
      expect([res.status, res.headers.get("location")], path).toEqual([308, to]);
    }
    expect((await get("https://apps.workers.test/", undefined, env)).status).toBe(404);
    expect((await get("https://apps.workers.test/favicon.ico", undefined, env)).status).toBe(404);
  });
});

describe("configuration", () => {
  it("answers 500 for an unknown mode or a missing secret", async () => {
    expect((await get(`${PATH_HOST}/my-app/`, undefined, { ...pathEnv(), APPS_MODE: "weird" })).status).toBe(500);
    expect((await get(`${PATH_HOST}/my-app/`, undefined, { ...pathEnv(), AGENT_PROXY_SECRET: "" })).status).toBe(500);
    expect((await get("https://x.pnapps.test/", undefined, { ...subEnv(), APPS_DOMAIN: "" })).status).toBe(500);
  });
});

describe("saved source", () => {
  const gzip = (size = 100, fill = 0) => {
    const bytes = new Uint8Array(size);
    bytes[0] = 0x1f;
    bytes[1] = 0x8b;
    for (let i = 2; i < size; i++) bytes[i] = (i + fill) % 251;
    return bytes;
  };

  async function putSource(slug: string, version: string, body: BodyInit | Uint8Array | null, init: { token?: string | null; host?: string; env?: Env; headers?: Record<string, string> } = {}) {
    const token = init.token === undefined ? await deployToken(slug) : init.token;
    const headers: Record<string, string> = { ...init.headers };
    if (token) headers.authorization = `Bearer ${token}`;
    return run(new Request(`${init.host ?? PATH_HOST}/_source/${slug}/${version}`, { method: "PUT", headers, body: body as BodyInit | null }), init.env);
  }

  async function getSource(slug: string, init: { token?: string | null; host?: string; env?: Env } = {}) {
    const token = init.token === undefined ? await deployToken(slug) : init.token;
    return run(new Request(`${init.host ?? PATH_HOST}/_source/${slug}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), init.env);
  }

  /** A version with its files and source, committed the way the runner does. */
  async function release(slug: string, version: string, source: Uint8Array) {
    expect((await put(slug, version, "index.html", version)).status).toBe(200);
    expect((await putSource(slug, version, source)).status).toBe(204);
    return run(
      new Request(`${PATH_HOST}/_deploy/${slug}/${version}/commit`, { method: "POST", headers: { authorization: `Bearer ${await deployToken(slug)}` }, body: JSON.stringify({ files: 1, source: true }) }),
    );
  }

  it("stages the body at private/<slug>/<version>/source.tgz and answers 204 with no body", async () => {
    const res = await putSource("my-app", "v1", gzip());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(bucket.keys()).toEqual(["private/my-app/v1/source.tgz"]);
    expect(bucket.objects.get("private/my-app/v1/source.tgz")?.contentType).toBe("application/gzip");
  });

  it("serves the source of the live version, and answers 404 until a version with a source is live", async () => {
    await putSource("my-app", "v1", gzip(40));
    const staged = await getSource("my-app");
    expect(staged.status).toBe(404);
    expect((await jsonOf(staged)).error?.code).toBe("no_source");

    expect((await release("my-app", "v1", gzip(40))).status).toBe(200);
    const bytes = gzip(64);
    expect((await release("my-app", "v2", bytes)).status).toBe(200);
    const res = await getSource("my-app");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("lets a source token read but never write, and only for its own slug", async () => {
    expect((await release("my-app", "v1", gzip(32))).status).toBe(200);
    const source = await signToken(SECRET, "source", "my-app", 600);
    expect((await getSource("my-app", { token: source })).status).toBe(200);
    expect((await putSource("my-app", "v2", gzip(8), { token: source })).status).toBe(401);
    expect((await getSource("other-app", { token: source })).status).toBe(403);
    expect((await getSource("my-app", { token: await signToken(SECRET, "source", "my-app", -5) })).status).toBe(401);
    const upload = await put("my-app", "v2", "index.html", "x", { token: source });
    expect(upload.status).toBe(401);
  });

  it("does not authorize an artifact token to deploy or access saved source, even for the same slug", async () => {
    const slug = "my-app";
    expect((await release(slug, "v1", gzip())).status).toBe(200);
    const keys = bucket.keys();
    const token = await signToken(SECRET, "artifact", slug, 600);
    expect((await put(slug, "v2", "index.html", "x", { token })).status).toBe(401);
    expect((await commit(slug, "v2", 1, { token })).status).toBe(401);
    expect((await putSource(slug, "v2", gzip(), { token })).status).toBe(401);
    expect((await getSource(slug, { token })).status).toBe(401);
    expect(bucket.keys()).toEqual(keys);
  });

  it("answers 404 when no source is saved", async () => {
    const res = await getSource("my-app");
    expect(res.status).toBe(404);
    expect((await jsonOf(res)).error?.code).toBe("no_source");
  });

  it("keeps the live version and its source together when the next version never commits", async () => {
    const first = gzip(50, 1);
    expect((await release("my-app", "v1", first)).status).toBe(200);

    // an edit stages its source, but its commit never arrives (or is refused)
    expect((await putSource("my-app", "v2", gzip(60, 2))).status).toBe(204);
    expect((await put("my-app", "v2", "index.html", "v2")).status).toBe(200);
    expect((await commit("my-app", "v2", 5)).status).toBe(409);

    expect((await (await get(`${PATH_HOST}/my-app/`)).text())).toBe("v1");
    expect(new Uint8Array(await (await getSource("my-app")).arrayBuffer())).toEqual(first);
  });

  it("refuses a commit that names a source nobody saved, and leaves the live version as it was", async () => {
    expect((await release("my-app", "v1", gzip(50))).status).toBe(200);
    expect((await put("my-app", "v2", "index.html", "v2")).status).toBe(200);
    const res = await run(
      new Request(`${PATH_HOST}/_deploy/my-app/v2/commit`, { method: "POST", headers: { authorization: `Bearer ${await deployToken("my-app")}` }, body: JSON.stringify({ files: 1, source: true }) }),
    );
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).error?.code).toBe("source_missing");
    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toBe("v1");
  });

  it("still commits a version that names no source, and then has none to serve", async () => {
    await release("my-app", "v1", gzip(50));
    await deploy("my-app", "v2", { "index.html": "2" });
    expect((await getSource("my-app")).status).toBe(404);
  });

  it("refuses to replace the source of the version that is live", async () => {
    await release("my-app", "v1", gzip(50, 1));
    const res = await putSource("my-app", "v1", gzip(50, 2));
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).error?.code).toBe("version_live");
  });

  it("requires a deploy token whose subject is the slug in the URL, for both methods", async () => {
    await release("my-app", "v1", gzip());
    for (const token of [null, "garbage", await deployToken("my-app", -5), await signToken(SECRET, "run", "my-app", 600)]) {
      expect((await getSource("my-app", { token })).status).toBe(401);
      expect((await putSource("my-app", "v2", gzip(), { token })).status).toBe(401);
    }
    const other = await getSource("my-app", { token: await deployToken("other-app") });
    expect(other.status).toBe(403);
    expect((await jsonOf(other)).error?.code).toBe("wrong_app");
    expect((await putSource("my-app", "v2", gzip(), { token: await deployToken("other-app") })).status).toBe(403);
    expect(bucket.keys("private/")).toEqual(["private/my-app/v1/source.tgz"]);
  });

  it("lets a remix read one slug and stage a source for another, each with its own token", async () => {
    await release("my-app", "v1", gzip(50));
    const read = await getSource("my-app", { token: await deployToken("my-app") });
    expect(read.status).toBe(200);
    expect((await putSource("remix-app", "r1", new Uint8Array(await read.arrayBuffer()), { token: await deployToken("remix-app") })).status).toBe(204);
    expect(bucket.keys("private/")).toEqual(["private/my-app/v1/source.tgz", "private/remix-app/r1/source.tgz"]);
  });

  it("accepts exactly 5 MB and refuses 5 MB plus one", async () => {
    expect((await putSource("my-app", "v1", gzip(MAX_SOURCE_BYTES))).status).toBe(204);
    const big = await putSource("my-app", "v2", gzip(MAX_SOURCE_BYTES + 1));
    expect(big.status).toBe(413);
    expect((await jsonOf(big)).error?.code).toBe("source_too_large");
    expect(bucket.keys()).toEqual(["private/my-app/v1/source.tgz"]);
  });

  it("refuses a body that is not gzip, an empty body, a bad slug, a bad version and other methods", async () => {
    expect((await putSource("my-app", "v1", "plain text")).status).toBe(400);
    expect((await putSource("my-app", "v1", null)).status).toBe(400);
    const reserved = await putSource("www", "v1", gzip(), { token: await deployToken("www") });
    expect(reserved.status).toBe(400);
    expect((await jsonOf(reserved)).error?.code).toBe("invalid_slug");
    const badVersion = await putSource("my-app", "..%2Fx", gzip());
    expect(badVersion.status).toBe(400);
    expect((await jsonOf(badVersion)).error?.code).toBe("invalid_version");
    const wrong = await run(new Request(`${PATH_HOST}/_source/my-app`, { method: "PUT", headers: { authorization: `Bearer ${await deployToken("my-app")}` }, body: gzip() }));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET");
    const getVersion = await run(new Request(`${PATH_HOST}/_source/my-app/v1`, { headers: { authorization: `Bearer ${await deployToken("my-app")}` } }));
    expect(getVersion.status).toBe(405);
    expect(getVersion.headers.get("allow")).toBe("PUT");
    expect((await run(new Request(`${PATH_HOST}/_source/my-app/v1/x`, { method: "PUT", body: gzip() }))).status).toBe(404);
    expect(bucket.keys()).toEqual([]);
  });

  it("is never served through an app host or an app path", async () => {
    await release("my-app", "v1", gzip());
    for (const url of [`${PATH_HOST}/my-app/source.tgz`, `${PATH_HOST}/my-app/../private/my-app/v1/source.tgz`, `${PATH_HOST}/my-app/private/my-app/v1/source.tgz`]) {
      const res = await get(url);
      expect(res.headers.get("content-type")).not.toBe("application/gzip");
    }
    const env = subEnv();
    const token = await deployToken("my-app");
    const onAppHost = await run(new Request("https://my-app.pnapps.test/_source/my-app", { headers: { authorization: `Bearer ${token}` } }), env);
    expect(onAppHost.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await onAppHost.text()).toBe("v1");
    expect((await get("https://my-app.pnapps.test/private/my-app/v1/source.tgz", undefined, env)).status).toBe(404);
    expect((await getSource("my-app", { host: "https://pnapps.test", env })).status).toBe(200);
    expect((await getSource("my-app", { host: "https://apps.workers.test", env })).status).toBe(200);
  });

  it("keeps the source of the live and the previous version, and prunes older ones with their files", async () => {
    await release("my-app", "v1", gzip(30));
    await release("my-app", "v2", gzip(31));
    bucket.age(2 * 60 * 60 * 1000);
    await release("my-app", "v3", gzip(32));
    expect(bucket.keys("private/")).toEqual(["private/my-app/v2/source.tgz", "private/my-app/v3/source.tgz"]);
    expect(bucket.keys("apps/my-app/")).toEqual(["apps/my-app/live.json", "apps/my-app/v2/index.html", "apps/my-app/v3/index.html"]);
  });

  it("never prunes another app's source", async () => {
    await release("my-appx", "v1", gzip());
    await release("my-app", "v1", gzip());
    await release("my-app", "v2", gzip());
    await release("my-app", "v3", gzip());
    expect(bucket.keys("private/my-appx/")).toEqual(["private/my-appx/v1/source.tgz"]);
  });

  it("answers the commit even when pruning old versions fails, since the new version is already live", async () => {
    await release("my-app", "v1", gzip());
    await release("my-app", "v2", gzip());
    const real = bucket.delete.bind(bucket);
    bucket.delete = async () => {
      throw new Error("r2 unavailable");
    };
    const res = await release("my-app", "v3", gzip());
    bucket.delete = real;
    expect(res.status).toBe(200);
    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toBe("v3");
  });

  it("is removed by the signed delete of the app with every version, and only that app's", async () => {
    await release("my-app", "v1", gzip());
    await release("my-app", "v2", gzip());
    await release("my-appx", "v1", gzip());
    await putSource("my-app", "v3", gzip());
    expect((await signedDelete("my-app")).status).toBe(200);
    expect(bucket.keys("private/my-app/")).toEqual([]);
    expect(bucket.keys("apps/my-app/")).toEqual([]);
    expect(bucket.keys("private/my-appx/")).toEqual(["private/my-appx/v1/source.tgz"]);
  });

  it("keeps the source and files of a version that went live while an older commit was still pruning", async () => {
    await release("my-app", "v1", gzip(30));
    expect((await put("my-app", "v2", "index.html", "v2")).status).toBe(200);
    expect((await putSource("my-app", "v2", gzip(31))).status).toBe(204);

    // v2 is committing: its live.json is written and it is about to list the private prefix when v3 goes live in full
    const real = bucket.list.bind(bucket);
    let armed = true;
    bucket.list = async (options) => {
      if (armed && options?.prefix === "private/my-app/") {
        armed = false;
        expect((await release("my-app", "v3", gzip(32))).status).toBe(200);
      }
      return real(options);
    };
    const res = await run(
      new Request(`${PATH_HOST}/_deploy/my-app/v2/commit`, { method: "POST", headers: { authorization: `Bearer ${await deployToken("my-app")}` }, body: JSON.stringify({ files: 1, source: true }) }),
    );
    bucket.list = real;
    expect(res.status).toBe(200);

    expect(await (await get(`${PATH_HOST}/my-app/`)).text()).toBe("v3");
    expect(new Uint8Array(await (await getSource("my-app")).arrayBuffer())).toEqual(gzip(32));
    expect(bucket.keys("private/my-app/")).toContain("private/my-app/v3/source.tgz");
  });

  describe("after the app is deleted", () => {
    const commitSource = async () =>
      run(new Request(`${PATH_HOST}/_deploy/my-app/v2/commit`, { method: "POST", headers: { authorization: `Bearer ${await deployToken("my-app")}` }, body: JSON.stringify({ files: 1, source: true }) }));

    it("refuses files, source and commits from a publisher that still holds a deploy token, and stores nothing", async () => {
      await release("my-app", "v1", gzip());
      expect((await signedDelete("my-app")).status).toBe(200);
      const upload = await put("my-app", "v2", "index.html", "v2");
      expect(upload.status).toBe(410);
      expect((await jsonOf(upload)).error?.code).toBe("app_deleted");
      expect((await putSource("my-app", "v2", gzip())).status).toBe(410);
      expect((await commitSource()).status).toBe(410);
      expect(bucket.keys()).toEqual(["deleted/my-app"]);
      expect((await get(`${PATH_HOST}/my-app/`)).status).toBe(404);
      expect((await getSource("my-app")).status).toBe(404);
    });

    it("stops refusing once the hold on the name is over, so the next owner can deploy, and not a day before", async () => {
      const day = 24 * 60 * 60 * 1000;
      await bucket.put("deleted/my-app", new Date(Date.now() - 29 * day).toISOString());
      expect((await put("my-app", "v1", "index.html", "x")).status).toBe(410);
      await bucket.put("deleted/my-app", new Date(Date.now() - 31 * day).toISOString());
      expect((await put("my-app", "v1", "index.html", "x")).status).toBe(200);
      expect(bucket.keys()).toEqual(["apps/my-app/v1/index.html", "deleted/my-app"]);
      expect((await commit("my-app", "v1", 1)).status).toBe(200);
      expect((await get(`${PATH_HOST}/my-app/`)).status).toBe(200);
    });

    it("never removes a tombstone to expire it, so a delete that lands while a write is checking it still wins", async () => {
      const day = 24 * 60 * 60 * 1000;
      await release("my-app", "v1", gzip());
      await bucket.put("deleted/my-app", new Date(Date.now() - 31 * day).toISOString());
      const real = bucket.get.bind(bucket);
      let armed = true;
      bucket.get = async (key) => {
        const found = await real(key);
        if (armed && key === "deleted/my-app") {
          armed = false;
          expect((await signedDelete("my-app")).status).toBe(200);
        }
        return found;
      };
      const res = await put("my-app", "v2", "index.html", "v2");
      bucket.get = real;
      expect(res.status).toBe(410);
      expect(bucket.keys()).toEqual(["deleted/my-app"]);
      expect((await put("my-app", "v3", "index.html", "v3")).status).toBe(410);
    });

    it("keeps refusing for a tombstone it cannot read", async () => {
      await bucket.put("deleted/my-app", "garbage");
      expect((await put("my-app", "v1", "index.html", "x")).status).toBe(410);
    });

    it("can be deleted again, and leaves other apps alone", async () => {
      await release("my-appx", "v1", gzip());
      expect((await signedDelete("my-app")).status).toBe(200);
      expect((await signedDelete("my-app")).status).toBe(200);
      expect((await put("my-appx", "v2", "index.html", "x")).status).toBe(200);
    });

    it("removes a file that lands while the delete is running", async () => {
      await release("my-app", "v1", gzip());
      const real = bucket.put.bind(bucket);
      let armed = true;
      bucket.put = async (key, value, options) => {
        if (armed && key.startsWith("apps/my-app/v2/")) {
          armed = false;
          expect((await signedDelete("my-app")).status).toBe(200);
        }
        return real(key, value, options);
      };
      const res = await put("my-app", "v2", "index.html", "v2");
      bucket.put = real;
      expect(res.status).toBe(410);
      expect(bucket.keys()).toEqual(["deleted/my-app"]);
    });

    it("removes a source and a live.json that land while the delete is running", async () => {
      await release("my-app", "v1", gzip());
      await put("my-app", "v2", "index.html", "v2");
      await putSource("my-app", "v2", gzip());
      const real = bucket.put.bind(bucket);
      let armed = true;
      bucket.put = async (key, value, options) => {
        if (armed && key === "apps/my-app/live.json") {
          armed = false;
          expect((await signedDelete("my-app")).status).toBe(200);
        }
        return real(key, value, options);
      };
      expect((await commitSource()).status).toBe(410);
      bucket.put = real;
      expect(bucket.keys()).toEqual(["deleted/my-app"]);

      const lateSource = bucket.put.bind(bucket);
      bucket.put = async (key, value, options) => {
        if (key.startsWith("private/my-app/")) await signedDelete("my-app");
        return lateSource(key, value, options);
      };
      expect((await putSource("my-app", "v9", gzip())).status).toBe(410);
      bucket.put = lateSource;
      expect(bucket.keys()).toEqual(["deleted/my-app"]);
    });
  });
});

describe("artifacts", () => {
  const artifactToken = (slug: string, ttl = 600) => signToken(SECRET, "artifact", slug, ttl);
  const putArtifact = async (slug: string, name: string, body: BodyInit | null, token?: string | null) => {
    const bearer = token === undefined ? await artifactToken(slug) : token;
    return run(new Request(`${PATH_HOST}/_artifact/${slug}/${name}`, { method: "PUT", headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, body }));
  };
  const getArtifact = async (slug: string, name: string, token?: string | null) => {
    const bearer = token === undefined ? await artifactToken(slug) : token;
    return run(new Request(`${PATH_HOST}/_artifact/${slug}/${name}`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} }));
  };

  it.each([
    ["demo.gif", "image/gif"],
    ["cover-1.png", "image/png"],
    ["cover-2.png", "image/png"],
    ["chart.png", "image/png"],
  ])("stores %s privately and reads it back with its content type", async (name, contentType) => {
    expect((await putArtifact("lk-abc123", name, "file-bytes")).status).toBe(204);
    expect(bucket.keys()).toEqual([`artifacts/lk-abc123/${name}`]);
    const res = await getArtifact("lk-abc123", name);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(contentType);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("file-bytes");
  });

  it("needs an unexpired artifact token for the same slug, and answers 404 for a missing file", async () => {
    const slug = "lk-abc123";
    for (const token of [null, await artifactToken(slug, -5), await deployToken(slug), await signToken(SECRET, "source", slug, 600)]) {
      expect((await putArtifact(slug, "demo.gif", "x", token)).status).toBe(401);
      expect((await getArtifact(slug, "demo.gif", token)).status).toBe(401);
    }
    const other = await artifactToken("lk-abc456");
    expect((await putArtifact(slug, "demo.gif", "x", other)).status).toBe(403);
    expect((await getArtifact(slug, "demo.gif", other)).status).toBe(403);
    const missing = await getArtifact(slug, "cover-1.png");
    expect(missing.status).toBe(404);
    expect((await jsonOf(missing)).error?.code).toBe("no_artifact");
  });

  it("refuses names outside the allowlist, nested paths, other methods and files over 8 MB", async () => {
    for (const name of ["..", "a%2Fb.png", "Demo.gif", ".hidden", "a/b.png", "other.png", "cover-3.png", "readme.md"]) {
      expect((await putArtifact("lk-abc123", name, "x")).status).toBe(400);
      expect((await getArtifact("lk-abc123", name)).status).toBe(400);
    }
    const wrong = await run(new Request(`${PATH_HOST}/_artifact/lk-abc123/demo.gif`, { method: "DELETE", headers: { authorization: `Bearer ${await artifactToken("lk-abc123")}` } }));
    expect(wrong.status).toBe(405);
    const big = await putArtifact("lk-abc123", "demo.gif", new Uint8Array(8 * 1024 * 1024 + 1));
    expect(big.status).toBe(413);
    expect((await putArtifact("lk-abc123", "demo.gif", new Uint8Array(8 * 1024 * 1024))).status).toBe(204);
  });

  it("is never served as part of an app and goes with the app's signed delete", async () => {
    await putArtifact("lk-abc123", "demo.gif", "x");
    await putArtifact("lk-abc1234", "demo.gif", "y");
    expect((await get(`${PATH_HOST}/lk-abc123/demo.gif`)).status).toBe(404);
    expect((await signedDelete("lk-abc123")).status).toBe(200);
    expect(bucket.keys()).toEqual(["artifacts/lk-abc1234/demo.gif", "deleted/lk-abc123"]);
    expect((await putArtifact("lk-abc123", "demo.gif", "again")).status).toBe(410);
    expect(bucket.keys()).toEqual(["artifacts/lk-abc1234/demo.gif", "deleted/lk-abc123"]);
  });
});

describe("publication receipt (#14)", () => {
  const receiptRequest = async (slug: string, version: string, body = JSON.stringify({ slug, version }), tweak: (h: Record<string, string>) => void = () => {}) => {
    const headers: Record<string, string> = { ...(await signBody(SECRET, body)) };
    tweak(headers);
    return run(new Request(`${PATH_HOST}/_deploy/${slug}/${version}/receipt`, { method: "POST", headers, body }));
  };

  it("says whether a version is the live one, to a caller holding the shared secret", async () => {
    await deploy("my-app", "run-1", { "index.html": "one" });
    expect(await jsonOf(await receiptRequest("my-app", "run-1"))).toEqual({ published: true });
    expect(await jsonOf(await receiptRequest("my-app", "run-2"))).toEqual({ published: false });
    await deploy("my-app", "run-2", { "index.html": "two" });
    expect(await jsonOf(await receiptRequest("my-app", "run-2"))).toEqual({ published: true });
    expect(await jsonOf(await receiptRequest("my-app", "run-1"))).toEqual({ published: false });
    expect(await jsonOf(await receiptRequest("other-app", "run-1"))).toEqual({ published: false });
  });

  it("refuses a deploy token, a bad signature and a body that names another app or version", async () => {
    await deploy("my-app", "run-1", { "index.html": "one" });
    const withToken = await run(new Request(`${PATH_HOST}/_deploy/my-app/run-1/receipt`, { method: "POST", headers: { authorization: `Bearer ${await deployToken("my-app")}` }, body: JSON.stringify({ slug: "my-app", version: "run-1" }) }));
    expect(withToken.status).toBe(401);
    expect((await receiptRequest("my-app", "run-1", undefined, (h) => (h["x-pn-signature"] = "0".repeat(64)))).status).toBe(401);
    expect((await receiptRequest("my-app", "run-1", JSON.stringify({ slug: "other-app", version: "run-1" }))).status).toBe(400);
    expect((await receiptRequest("my-app", "run-1", JSON.stringify({ slug: "my-app", version: "run-2" }))).status).toBe(400);
  });
});

describe("caching of assets (#20)", () => {
  it("serves a stable asset name with a short cache and never falls back to the previous version for it", async () => {
    await deploy("my-app", "v1", { "index.html": "one", "assets/logo.svg": "<svg>1</svg>", "assets/index-4f9c2a7e.js": "hashed" });
    await deploy("my-app", "v2", { "index.html": "two" });
    const stable = await get(`${PATH_HOST}/my-app/assets/logo.svg`);
    expect(stable.status).toBe(404);
    expect((await get(`${PATH_HOST}/my-app/assets/index-4f9c2a7e.js`)).status).toBe(200);

    await deploy("my-app", "v3", { "index.html": "three", "assets/logo.svg": "<svg>3</svg>" });
    const replaced = await get(`${PATH_HOST}/my-app/assets/logo.svg`);
    expect(await replaced.text()).toBe("<svg>3</svg>");
    expect(replaced.headers.get("cache-control")).toBe("public, max-age=60");
  });
});
