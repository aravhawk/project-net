import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  it("does not follow a link out of the build to a file or folder elsewhere (#2)", async () => {
    const outside = mkdtempSync(path.join(tmpdir(), "pn-outside-"));
    try {
      writeFileSync(path.join(outside, "secret.txt"), "another tenant's data");
      mkdirSync(path.join(outside, "dir"));
      writeFileSync(path.join(outside, "dir/index.html"), "<h1>elsewhere</h1>");
      symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "assets/leak.txt"));
      symlinkSync(outside, path.join(dir, "linked"));
      symlinkSync(path.join(outside, "dir/index.html"), path.join(dir, "about/linked.html"));
      for (const p of ["/assets/leak.txt", "/linked/secret.txt", "/linked/dir/index.html", "/about/linked.html"]) {
        const res = await get(p);
        expect(await res.text(), p).not.toMatch(/another tenant|elsewhere/);
      }
      expect((await get("/assets/leak.txt")).status).toBe(404);
      expect(await (await get("/assets/app.js")).text()).toBe("1");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("serves a link whose target is inside the build", async () => {
    symlinkSync(path.join(dir, "assets/app.js"), path.join(dir, "assets/alias.js"));
    expect(await (await get("/assets/alias.js")).text()).toBe("1");
  });

  it("binds to the first port asked for", async () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    await expect(startStaticServer(dir, server.port, "127.0.0.1")).rejects.toThrow(/EADDRINUSE/);
  });
});
