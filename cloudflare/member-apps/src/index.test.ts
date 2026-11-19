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
    for (const slug of ["www", "admin", "_deploy", "ab", "My-App"]) {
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
    await deploy("my-app", "v3", { "index.html": "3" });
    expect(bucket.keys("apps/my-app/")).toEqual(["apps/my-app/live.json", "apps/my-app/v2/b.js", "apps/my-app/v2/index.html", "apps/my-app/v3/index.html"]);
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
      "assets/app-123.js": "console.log(1)",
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
      "assets/app-123.js": "text/javascript; charset=utf-8",
      "assets/logo.svg": "image/svg+xml",
      "blob.unknown": "application/octet-stream",
    };
    for (const [path, type] of Object.entries(types)) expect((await get(`${PATH_HOST}/my-app/${path}`)).headers.get("content-type"), path).toBe(type);
  });

  it("caches only files under assets as immutable", async () => {
    expect((await get(`${PATH_HOST}/my-app/assets/app-123.js`)).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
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
    await deploy("my-app", "v1", { "index.html": "<h1>home</h1>", "assets/a.js": "1" });
  });

  it("maps <slug>.<domain> to the app", async () => {
    const res = await get("https://my-app.pnapps.test/", undefined, subEnv());
    expect(await res.text()).toBe("<h1>home</h1>");
    expect((await get("https://MY-APP.pnapps.test/assets/a.js", undefined, subEnv())).headers.get("cache-control")).toContain("immutable");
    expect((await get("https://my-app.pnapps.test/some/route", undefined, subEnv())).status).toBe(200);
  });

  it("404s for nested hosts, reserved slugs, unknown apps and hosts outside the domain", async () => {
    for (const host of ["a.my-app.pnapps.test", "www.pnapps.test", "ghost-app.pnapps.test", "pnapps.test", "my-app.evil.test"]) {
      expect((await get(`https://${host}/`, undefined, subEnv())).status, host).toBe(404);
    }
  });

  it("deploys through the apex or workers.dev host, never through an app's own host", async () => {
    const env = subEnv();
    expect((await put("new-app", "v1", "index.html", "x", { host: "https://pnapps.test", env })).status).toBe(200);
    expect((await put("new-app", "v1", "a.html", "x", { host: "https://apps.workers.test", env })).status).toBe(200);
    expect((await put("new-app", "v2", "index.html", "x", { host: "https://my-app.pnapps.test", env })).status).toBe(405);
    expect((await get("https://pnapps.test/new-app/", undefined, env)).status).toBe(404);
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
  const gzip = (size = 100) => {
    const bytes = new Uint8Array(size);
    bytes[0] = 0x1f;
    bytes[1] = 0x8b;
    for (let i = 2; i < size; i++) bytes[i] = i % 251;
    return bytes;
  };

  async function putSource(slug: string, body: BodyInit | null, init: { token?: string | null; host?: string; env?: Env; headers?: Record<string, string> } = {}) {
    const token = init.token === undefined ? await deployToken(slug) : init.token;
    const headers: Record<string, string> = { ...init.headers };
    if (token) headers.authorization = `Bearer ${token}`;
    return run(new Request(`${init.host ?? PATH_HOST}/_source/${slug}`, { method: "PUT", headers, body }), init.env);
  }

  async function getSource(slug: string, init: { token?: string | null; host?: string; env?: Env } = {}) {
    const token = init.token === undefined ? await deployToken(slug) : init.token;
    return run(new Request(`${init.host ?? PATH_HOST}/_source/${slug}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), init.env);
  }

  it("stores the body at private/<slug>/source.tgz and answers 204 with no body", async () => {
    const res = await putSource("my-app", gzip());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(bucket.keys()).toEqual(["private/my-app/source.tgz"]);
    expect(bucket.objects.get("private/my-app/source.tgz")?.contentType).toBe("application/gzip");
  });

  it("returns the saved bytes as application/gzip and replaces them on a second save", async () => {
    await putSource("my-app", gzip(40));
    const bytes = gzip(64);
    await putSource("my-app", bytes);
    const res = await getSource("my-app");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("lets a source token read but never write, and only for its own slug", async () => {
    await putSource("my-app", gzip(32));
    const source = await signToken(SECRET, "source", "my-app", 600);
    expect((await getSource("my-app", { token: source })).status).toBe(200);
    expect((await putSource("my-app", gzip(8), { token: source })).status).toBe(401);
    expect((await getSource("other-app", { token: source })).status).toBe(403);
    expect((await getSource("my-app", { token: await signToken(SECRET, "source", "my-app", -5) })).status).toBe(401);
    const upload = await put("my-app", "v1", "index.html", "x", { token: source });
    expect(upload.status).toBe(401);
  });

  it("answers 404 when no source is saved", async () => {
    const res = await getSource("my-app");
    expect(res.status).toBe(404);
    expect((await jsonOf(res)).error?.code).toBe("no_source");
  });

  it("requires a deploy token whose subject is the slug in the URL, for both methods", async () => {
    await putSource("my-app", gzip());
    for (const token of [null, "garbage", await deployToken("my-app", -5), await signToken(SECRET, "run", "my-app", 600)]) {
      expect((await getSource("my-app", { token })).status).toBe(401);
      expect((await putSource("my-app", gzip(), { token })).status).toBe(401);
    }
    const other = await getSource("my-app", { token: await deployToken("other-app") });
    expect(other.status).toBe(403);
    expect((await jsonOf(other)).error?.code).toBe("wrong_app");
    expect((await putSource("my-app", gzip(), { token: await deployToken("other-app") })).status).toBe(403);
    expect(bucket.keys()).toEqual(["private/my-app/source.tgz"]);
  });

  it("lets a remix read one slug and save to another, each with its own token", async () => {
    await putSource("my-app", gzip(50));
    const read = await getSource("my-app", { token: await deployToken("my-app") });
    expect(read.status).toBe(200);
    expect((await putSource("remix-app", new Uint8Array(await read.arrayBuffer()), { token: await deployToken("remix-app") })).status).toBe(204);
    expect(bucket.keys()).toEqual(["private/my-app/source.tgz", "private/remix-app/source.tgz"]);
  });

  it("accepts exactly 5 MB and refuses 5 MB plus one", async () => {
    expect((await putSource("my-app", gzip(MAX_SOURCE_BYTES))).status).toBe(204);
    const big = await putSource("my-app", gzip(MAX_SOURCE_BYTES + 1));
    expect(big.status).toBe(413);
    expect((await jsonOf(big)).error?.code).toBe("source_too_large");
    expect(bucket.objects.get("private/my-app/source.tgz")?.bytes.byteLength).toBe(MAX_SOURCE_BYTES);
  });

  it("refuses a body that is not gzip, an empty body, a bad slug and other methods", async () => {
    expect((await putSource("my-app", "plain text")).status).toBe(400);
    expect((await putSource("my-app", null)).status).toBe(400);
    const reserved = await putSource("www", gzip(), { token: await deployToken("www") });
    expect(reserved.status).toBe(400);
    expect((await jsonOf(reserved)).error?.code).toBe("invalid_slug");
    const wrong = await run(new Request(`${PATH_HOST}/_source/my-app`, { method: "DELETE", headers: { authorization: `Bearer ${await deployToken("my-app")}` } }));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET, PUT");
    expect(bucket.keys()).toEqual([]);
  });

  it("is never served through an app host or an app path", async () => {
    await putSource("my-app", gzip());
    await deploy("my-app", "v1", { "index.html": "<h1>hi</h1>" });
    for (const url of [`${PATH_HOST}/my-app/source.tgz`, `${PATH_HOST}/my-app/../private/my-app/source.tgz`, `${PATH_HOST}/my-app/private/my-app/source.tgz`]) {
      const res = await get(url);
      expect(res.headers.get("content-type")).not.toBe("application/gzip");
    }
    const env = subEnv();
    const token = await deployToken("my-app");
    const onAppHost = await run(new Request("https://my-app.pnapps.test/_source/my-app", { headers: { authorization: `Bearer ${token}` } }), env);
    expect(onAppHost.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await onAppHost.text()).toBe("<h1>hi</h1>");
    expect((await get("https://my-app.pnapps.test/private/my-app/source.tgz", undefined, env)).status).toBe(404);
    expect((await getSource("my-app", { host: "https://pnapps.test", env })).status).toBe(200);
    expect((await getSource("my-app", { host: "https://apps.workers.test", env })).status).toBe(200);
  });

  it("survives deploys and commits, which only touch apps/<slug>/", async () => {
    await putSource("my-app", gzip());
    await deploy("my-app", "v1", { "index.html": "1" });
    await deploy("my-app", "v2", { "index.html": "2" });
    await deploy("my-app", "v3", { "index.html": "3" });
    expect(bucket.keys("private/")).toEqual(["private/my-app/source.tgz"]);
  });

  it("is removed by the signed delete of the app, and only that app's", async () => {
    await putSource("my-app", gzip());
    await putSource("my-appx", gzip());
    await deploy("my-app", "v1", { "index.html": "1" });
    expect((await signedDelete("my-app")).status).toBe(200);
    expect(bucket.keys()).toEqual(["private/my-appx/source.tgz"]);
  });
});

describe("artifacts", () => {
  const putArtifact = async (slug: string, name: string, body: BodyInit | null, token?: string | null) => {
    const bearer = token === undefined ? await deployToken(slug) : token;
    return run(new Request(`${PATH_HOST}/_artifact/${slug}/${name}`, { method: "PUT", headers: bearer ? { authorization: `Bearer ${bearer}` } : {}, body }));
  };
  const getArtifact = async (slug: string, name: string, token?: string | null) => {
    const bearer = token === undefined ? await deployToken(slug) : token;
    return run(new Request(`${PATH_HOST}/_artifact/${slug}/${name}`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} }));
  };

  it("stores a file privately and reads it back with its content type", async () => {
    expect((await putArtifact("lk-abc123", "demo.gif", "GIF89a-bytes")).status).toBe(204);
    expect(bucket.keys()).toEqual(["private/lk-abc123/artifacts/demo.gif"]);
    const res = await getArtifact("lk-abc123", "demo.gif");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/gif");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("GIF89a-bytes");
  });

  it("needs the deploy token of the same slug, and answers 404 for a missing file", async () => {
    expect((await putArtifact("lk-abc123", "demo.gif", "x", null)).status).toBe(401);
    expect((await putArtifact("lk-abc123", "demo.gif", "x", await deployToken("other-app"))).status).toBe(403);
    expect((await getArtifact("lk-abc123", "demo.gif", await deployToken("other-app"))).status).toBe(403);
    const missing = await getArtifact("lk-abc123", "cover.png");
    expect(missing.status).toBe(404);
    expect((await jsonOf(missing)).error?.code).toBe("no_artifact");
  });

  it("refuses odd names, nested paths, other methods and files over 8 MB", async () => {
    for (const name of ["..", "a%2Fb.png", "Demo.gif", ".hidden", "a/b.png"]) {
      expect((await putArtifact("lk-abc123", name, "x")).status).toBe(400);
    }
    const wrong = await run(new Request(`${PATH_HOST}/_artifact/lk-abc123/demo.gif`, { method: "DELETE", headers: { authorization: `Bearer ${await deployToken("lk-abc123")}` } }));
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
    expect(bucket.keys()).toEqual(["private/lk-abc1234/artifacts/demo.gif"]);
  });
});
