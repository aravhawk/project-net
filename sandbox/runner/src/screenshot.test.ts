import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { playwrightScreenshot } from "./screenshot";
import { startStaticServer } from "./static-server";

/** True when Playwright and a Chromium for it are installed here. The sandbox template has both; a CI runner usually has neither. */
function browserAvailable(): boolean {
  try {
    const playwright = createRequire(import.meta.url)("playwright") as { chromium: { executablePath(): string } };
    return existsSync(playwright.chromium.executablePath());
  } catch {
    return false;
  }
}

describe.skipIf(!browserAvailable())("playwrightScreenshot (real Chromium)", () => {
  it("writes a 1280 by 800 PNG of the page", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "pn-shot-"));
    writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>t</title><body style='font-family:system-ui'><h1>Hello</h1></body>");
    const server = await startStaticServer(dir, 0, "127.0.0.1");
    try {
      const file = path.join(dir, "_pn", "cover.png");
      const size = await playwrightScreenshot({ url: server.url, file, width: 1280, height: 800 });
      const png = readFileSync(file);
      expect(size).toEqual({ width: 1280, height: 800 });
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 800]);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
