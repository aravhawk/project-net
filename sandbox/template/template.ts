import path from "node:path";
import { Template } from "e2b";
import { shellQuote } from "../../lib/agents/sandbox/shell";
import { NPM_CACHE_SEED, TEMPLATE_USER, stripSudoScript } from "../../lib/agents/sandbox/tenancy";

/** Node major version baked into the image. */
export const NODE_MAJOR = 24;

/** Where Chromium lives, readable by every tenant user. */
export const PLAYWRIGHT_BROWSERS_PATH = "/opt/pw-browsers";

/** Where the runner's bundle lives, and the launcher in `PATH` that the scheduler starts (`pn-runner run.json`). */
export const PN_RUNNER_BUNDLE = "/usr/local/lib/pn-runner/pn-runner.mjs";
export const PN_RUNNER_BIN = "/usr/local/bin/pn-runner";

/** The folder the template build copies files from. `PN_RUNNER_DIST` is relative to it. */
export const TEMPLATE_FILE_CONTEXT = path.resolve(__dirname, "..");

/** The runner bundle, made by `pnpm --dir sandbox/runner build`, relative to `TEMPLATE_FILE_CONTEXT`. The template build copies it from here. */
export const PN_RUNNER_DIST = "runner/dist/pn-runner.mjs";

/** Where that bundle is on disk. The template build checks it exists before it starts. */
export const PN_RUNNER_DIST_FILE = path.resolve(TEMPLATE_FILE_CONTEXT, PN_RUNNER_DIST);

/** Packages a typical Ship It build installs, fetched once so a run's `npm install` is served from the cache. */
export const WARM_PACKAGES = ["react", "react-dom", "vite", "@vitejs/plugin-react", "typescript", "eslint", "serve", "playwright"];

/**
 * The sandbox every builder run starts from (docs/agents.md sections 3 and 7a): Node, pnpm, git, ffmpeg (the Launch Kit demo GIF),
 * a warm npm cache, Playwright with Chromium, and the runner (`pn-runner`, built from sandbox/runner). The last step strips sudo from the template user (docs/agents.md section 7b), so it must stay
 * last. Per-run tenant users are created at run time with `addTenantScript`, not here.
 */
export const template = Template({ fileContextPath: TEMPLATE_FILE_CONTEXT })
  .fromBaseImage()
  .runCmd(
    [
      "apt-get update",
      "apt-get install -y --no-install-recommends ca-certificates curl git ffmpeg gnupg quota sudo util-linux procps",
      `curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR}.x | bash -`,
      "apt-get install -y --no-install-recommends nodejs",
      "npm install -g pnpm",
      "rm -rf /var/lib/apt/lists/*",
    ],
    { user: "root" },
  )
  .setEnvs({ PLAYWRIGHT_BROWSERS_PATH, NPM_CONFIG_UPDATE_NOTIFIER: "false", NPM_CONFIG_FUND: "false", NPM_CONFIG_AUDIT: "false" })
  .runCmd(
    [
      `mkdir -p ${PLAYWRIGHT_BROWSERS_PATH} ${NPM_CACHE_SEED}`,
      "mkdir -p /tmp/warm && cd /tmp/warm && npm init -y",
      `cd /tmp/warm && npm install --cache ${NPM_CACHE_SEED} --no-audit --no-fund ${WARM_PACKAGES.join(" ")}`,
      "npm install -g playwright",
      "playwright install --with-deps chromium",
      "rm -rf /tmp/warm",
      `chmod -R a+rX ${PLAYWRIGHT_BROWSERS_PATH} ${NPM_CACHE_SEED}`,
    ],
    { user: "root" },
  )
  .runCmd(`mkdir -p ${path.posix.dirname(PN_RUNNER_BUNDLE)}`, { user: "root" })
  .copy(PN_RUNNER_DIST, PN_RUNNER_BUNDLE, { user: "root", mode: 0o755 })
  .runCmd(
    `printf '%s\\n' '#!/bin/sh' 'exec node ${PN_RUNNER_BUNDLE} "$@"' > ${PN_RUNNER_BIN} && chmod 755 ${PN_RUNNER_BIN}`,
    { user: "root" },
  )
  .runCmd(`bash -c ${shellQuote(stripSudoScript(TEMPLATE_USER))}`, { user: "root" })
  .setUser(TEMPLATE_USER)
  .setWorkdir(`/home/${TEMPLATE_USER}`);
