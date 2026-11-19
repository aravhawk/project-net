import { chmodSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
export const BUNDLE_PATH = path.join(here, "dist", "pn-runner.mjs");

/**
 * Bundles the runner into one ES module, `dist/pn-runner.mjs`: the Pi SDK and the shared files under lib/agents are
 * inlined, Node's own modules are not. Playwright stays outside, because the sandbox template installs it with its browser.
 */
export async function bundle(outfile = BUNDLE_PATH) {
  await build({
    entryPoints: [path.join(here, "src", "main.ts")],
    outfile,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    external: ["playwright", "playwright-core", "chromium-bidi", "electron"],
    banner: {
      js: "#!/usr/bin/env node\nimport { createRequire as __pnCreateRequire } from \"node:module\";\nconst require = __pnCreateRequire(import.meta.url);",
    },
    legalComments: "none",
    logLevel: "info",
  });
  chmodSync(outfile, 0o755);
  return outfile;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await bundle();
