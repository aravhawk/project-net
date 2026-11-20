import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { mkdir } from "node:fs/promises";

export type ScreenshotRequest = { url: string; file: string; width: number; height: number };
export type ScreenshotFn = (request: ScreenshotRequest) => Promise<{ width: number; height: number }>;

/** Where the sandbox template keeps Chromium and the Playwright package (sandbox/template/template.ts). */
const DEFAULT_BROWSERS_PATH = "/opt/pw-browsers";
const GLOBAL_MODULE_DIRS = ["/usr/lib/node_modules", "/usr/local/lib/node_modules"];

type PlaywrightLike = {
  chromium: {
    launch(options: { args: string[] }): Promise<{
      newPage(options: { viewport: { width: number; height: number } }): Promise<{
        goto(url: string, options: { waitUntil: string; timeout: number }): Promise<unknown>;
        waitForTimeout(ms: number): Promise<void>;
        screenshot(options: { path: string; type: "png" }): Promise<unknown>;
      }>;
      close(): Promise<void>;
    }>;
  };
};

/**
 * Finds Playwright. A tenant's environment is cleared (`env -i`), so it cannot rely on NODE_PATH: the package is looked up
 * next to the runner and then in the global module folders the template installs it into.
 */
function locatePlaywright<T>(pick: (require: NodeJS.Require, name: string) => T): T {
  const bases = [import.meta.url, ...GLOBAL_MODULE_DIRS.map((d) => `file://${d}/`), ...(process.env.NODE_PATH ?? "").split(":").filter(Boolean).map((d) => `file://${d}/`)];
  let last: unknown;
  for (const base of bases) {
    for (const name of ["playwright", "playwright-core"]) {
      try {
        return pick(createRequire(base), name);
      } catch (err) {
        last = err;
      }
    }
  }
  throw new Error(`Playwright is not installed here (${last instanceof Error ? last.message.split("\n")[0] : "not found"}).`);
}

const loadPlaywright = () => locatePlaywright((require, name) => require(name) as PlaywrightLike);

/** The absolute path of the Playwright package's entry file, or null when it is not installed. A script run by the runner imports it from here. */
export function resolvePlaywrightPath(): string | null {
  try {
    return locatePlaywright((require, name) => require.resolve(name));
  } catch {
    return null;
  }
}

/** Where Chromium lives, when the template's folder exists. */
export function browsersPath(): string | undefined {
  return process.env.PLAYWRIGHT_BROWSERS_PATH ?? (existsSync(DEFAULT_BROWSERS_PATH) ? DEFAULT_BROWSERS_PATH : undefined);
}

/** Takes a PNG of the page with the template's Chromium. */
export const playwrightScreenshot: ScreenshotFn = async ({ url, file, width, height }) => {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(DEFAULT_BROWSERS_PATH)) process.env.PLAYWRIGHT_BROWSERS_PATH = DEFAULT_BROWSERS_PATH;
  const playwright = loadPlaywright();
  const browser = await playwright.chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(url, { waitUntil: "networkidle", timeout: 20_000 });
    await page.waitForTimeout(400);
    await mkdir(dirname(file), { recursive: true });
    await page.screenshot({ path: file, type: "png" });
    return { width, height };
  } finally {
    await browser.close();
  }
};
