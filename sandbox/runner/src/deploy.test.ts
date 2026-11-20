import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkDeployLimits, DeployError, deployDirectory, listFiles, MAX_DEPLOY_FILE_BYTES } from "./deploy";
import { retryFetch } from "./http";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "pn-dist-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (file: string, content: string | Uint8Array) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
};
const noSleep = async () => undefined;

type Seen = { method: string; url: string; auth: string | null; body: string };
function stub(handler: (seen: Seen) => Response | "network" = () => new Response(JSON.stringify({ ok: true, url: "https://apps.test/my-app/" }), { status: 200 })) {
  const seen: Seen[] = [];
  const fetchStub = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const entry: Seen = { method: init?.method ?? "GET", url: String(url), auth: new Headers(init?.headers).get("authorization"), body: init?.body ? Buffer.from(init.body as Uint8Array).toString("utf8") : "" };
    seen.push(entry);
    const out = handler(entry);
    if (out === "network") throw new Error("reset");
    return out;
  }) as unknown as typeof fetch;
  return { fetchStub, seen };
}

const options = (fetchStub: typeof fetch) => ({ dir, appsUrl: "https://apps.test", slug: "my-app", version: "run-1", token: "dep-tok", fetch: fetchStub, sleep: noSleep });

describe("deployDirectory", () => {
  it("PUTs every file to /_deploy/<slug>/<version>/<path> with the deploy token, then POSTs the commit with the count", async () => {
    put("index.html", "<h1>hi</h1>");
    put("assets/app-abc.js", "console.log(1)");
    put("assets/img/logo one.svg", "<svg/>");
    put("_pn/cover.png", "png");
    const { fetchStub, seen } = stub();
    const result = await deployDirectory(options(fetchStub));

    const puts = seen.filter((s) => s.method === "PUT");
    expect(puts.map((p) => p.url).sort()).toEqual([
      "https://apps.test/_deploy/my-app/run-1/_pn/cover.png",
      "https://apps.test/_deploy/my-app/run-1/assets/app-abc.js",
      "https://apps.test/_deploy/my-app/run-1/assets/img/logo%20one.svg",
      "https://apps.test/_deploy/my-app/run-1/index.html",
    ]);
    expect(puts.every((p) => p.auth === "Bearer dep-tok")).toBe(true);
    expect(puts.find((p) => p.url.endsWith("index.html"))?.body).toBe("<h1>hi</h1>");

    const last = seen[seen.length - 1];
    expect(last).toMatchObject({ method: "POST", url: "https://apps.test/_deploy/my-app/run-1/commit", auth: "Bearer dep-tok" });
    expect(JSON.parse(last.body)).toEqual({ files: 4 });
    expect(seen.indexOf(last)).toBe(4);
    expect(result).toMatchObject({ files: 4, url: "https://apps.test/my-app/" });
  });

  it("stages the source for the version after the files and before the commit, and the commit names it", async () => {
    put("index.html", "<h1>hi</h1>");
    const { fetchStub, seen } = stub();
    await deployDirectory({ ...options(fetchStub), source: Buffer.from([0x1f, 0x8b, 1]) });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "PUT https://apps.test/_deploy/my-app/run-1/index.html",
      "PUT https://apps.test/_source/my-app/run-1",
      "POST https://apps.test/_deploy/my-app/run-1/commit",
    ]);
    expect(seen[1].auth).toBe("Bearer dep-tok");
    expect(JSON.parse(seen[2].body)).toEqual({ files: 1, source: true });
  });

  it("does not commit when the source cannot be saved, so nothing goes live", async () => {
    put("index.html", "x");
    const { fetchStub, seen } = stub((s) => (s.url.includes("/_source/") ? new Response("{}", { status: 503 }) : new Response("{}", { status: 200 })));
    const error = await deployDirectory({ ...options(fetchStub), source: Buffer.from([0x1f, 0x8b]) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployError);
    expect((error as Error).message).toMatch(/while saving the source \(503\)/);
    expect(seen.some((s) => s.url.endsWith("/commit"))).toBe(false);
  });

  it("does not commit when the source upload loses its connection", async () => {
    put("index.html", "x");
    const { fetchStub, seen } = stub((s) => (s.url.includes("/_source/") ? "network" : new Response("{}", { status: 200 })));
    await expect(deployDirectory({ ...options(fetchStub), source: Buffer.from([0x1f, 0x8b]) })).rejects.toThrow(/while saving the source/);
    expect(seen.some((s) => s.url.endsWith("/commit"))).toBe(false);
  });

  it("retries an upload on a 5xx and a network error, and still commits", async () => {
    put("index.html", "x");
    let tries = 0;
    const { fetchStub, seen } = stub((s) => {
      if (s.method !== "PUT") return new Response("{}", { status: 200 });
      return ++tries === 1 ? new Response("{}", { status: 502 }) : tries === 2 ? "network" : new Response("{}", { status: 200 });
    });
    await deployDirectory(options(fetchStub));
    expect(seen.filter((s) => s.method === "PUT")).toHaveLength(3);
    expect(seen[seen.length - 1].method).toBe("POST");
  });

  it("stops at the first refused upload with the Worker's own message, and does not commit", async () => {
    put("index.html", "x");
    put("big.js", "y");
    const { fetchStub, seen } = stub((s) =>
      s.url.endsWith("big.js") ? new Response(JSON.stringify({ error: { code: "file_too_large", message: "A file is at most 2 MB." } }), { status: 413 }) : new Response("{}", { status: 200 }),
    );
    await expect(deployDirectory(options(fetchStub))).rejects.toThrow(/uploading big\.js \(413\): A file is at most 2 MB\./);
    expect(seen.some((s) => s.method === "POST")).toBe(false);
  });

  it("reports a refused commit", async () => {
    put("index.html", "x");
    const { fetchStub } = stub((s) => (s.method === "POST" ? new Response(JSON.stringify({ error: { message: "The version holds 0 files." } }), { status: 409 }) : new Response("{}", { status: 200 })));
    await expect(deployDirectory(options(fetchStub))).rejects.toThrow(/finishing \(409\)/);
  });

  it("does not retry a 4xx", async () => {
    put("index.html", "x");
    const { fetchStub, seen } = stub(() => new Response("{}", { status: 403 }));
    await expect(deployDirectory(options(fetchStub))).rejects.toBeInstanceOf(DeployError);
    expect(seen).toHaveLength(1);
  });
});

describe("checkDeployLimits", () => {
  const file = (p: string, bytes = 10) => ({ path: p, absolute: p, bytes });

  it("accepts a normal build", () => {
    expect(() => checkDeployLimits([file("index.html"), file("assets/a.js")])).not.toThrow();
  });

  it("explains each limit in plain words before anything is uploaded", () => {
    expect(() => checkDeployLimits([])).toThrow(/no files/);
    expect(() => checkDeployLimits([file("a.js")])).toThrow(/no index\.html/);
    expect(() => checkDeployLimits([file("index.html"), file("big.png", MAX_DEPLOY_FILE_BYTES + 1)])).toThrow(/big\.png is over 2 MB/);
    expect(() => checkDeployLimits(Array.from({ length: 501 }, (_, i) => file(i === 0 ? "index.html" : `f${i}`)))).toThrow(/501 files/);
    expect(() => checkDeployLimits(Array.from({ length: 14 }, (_, i) => file(i === 0 ? "index.html" : `f${i}`, 2 * 1024 * 1024)))).toThrow(/over 25 MB/);
  });
});

describe("listFiles", () => {
  it("lists files recursively with slash paths, sorted", async () => {
    put("b/c.txt", "1");
    put("a.txt", "22");
    expect((await listFiles(dir)).map((f) => [f.path, f.bytes])).toEqual([["a.txt", 2], ["b/c.txt", 1]]);
  });
});

describe("retryFetch", () => {
  it("returns a 4xx at once and the last 5xx after the attempts are used", async () => {
    const four = vi.fn(async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
    expect((await retryFetch("https://x.test", {}, { fetch: four, sleep: noSleep })).status).toBe(404);
    expect(four).toHaveBeenCalledTimes(1);
    const five = vi.fn(async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    expect((await retryFetch("https://x.test", {}, { fetch: five, attempts: 3, sleep: noSleep })).status).toBe(500);
    expect(five).toHaveBeenCalledTimes(3);
  });

  it("doubles the delay and throws the last network error", async () => {
    const delays: number[] = [];
    const down = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(retryFetch("https://x.test", {}, { fetch: down, attempts: 4, delayMs: 100, sleep: async (ms) => void delays.push(ms) })).rejects.toThrow("offline");
    expect(delays).toEqual([100, 200, 400]);
  });
});
