import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startStaticServer, type StaticServer } from "./static-server";

let dir: string;
let server: StaticServer;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "pn-static-"));
  mkdirSync(path.join(dir, "assets"));
  mkdirSync(path.join(dir, "about"));
  writeFileSync(path.join(dir, "index.html"), "<h1>home</h1>");
  writeFileSync(path.join(dir, "about/index.html"), "<h1>about</h1>");
  writeFileSync(path.join(dir, "assets/app.js"), "1");
  writeFileSync(path.join(dir, "..secret.txt"), "no");
  server = await startStaticServer(dir, 0, "127.0.0.1");
});
afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (p: string) => fetch(new URL(p, server.url));

describe("startStaticServer", () => {
  it("serves files with content types, folder indexes, and the root page for client routes", async () => {
    expect(await (await get("/")).text()).toBe("<h1>home</h1>");
    const js = await get("/assets/app.js");
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await (await get("/about/")).text()).toBe("<h1>about</h1>");
    expect(await (await get("/about")).text()).toBe("<h1>about</h1>");
    expect(await (await get("/some/client/route")).text()).toBe("<h1>home</h1>");
  });

  it("answers 404 for a missing file with an extension and never leaves the folder", async () => {
    expect((await get("/missing.png")).status).toBe(404);
    expect((await fetch(`${server.url}..%2F..%2Fetc%2Fpasswd`)).status).not.toBe(200);
    const raw = await fetch(new URL("/%2e%2e/%2e%2e/etc/passwd", server.url));
    expect(await raw.text()).not.toContain("root:");
  });

  it("binds to the first port asked for", async () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    await expect(startStaticServer(dir, server.port, "127.0.0.1")).rejects.toThrow(/EADDRINUSE/);
  });
});
