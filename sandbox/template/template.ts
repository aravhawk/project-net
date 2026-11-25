import path from "node:path";
import { Template } from "e2b";
import { shellQuote } from "../../lib/agents/sandbox/shell";
import { NPM_CACHE_SEED, TEMPLATE_USER, TENANT_PATH, stripSudoScript } from "../../lib/agents/sandbox/tenancy";

/** Node major version baked into the image. */
export const NODE_MAJOR = 24;

/** The only `node` in the image: the nodesource package's. The launcher calls it by this path so it never depends on `PATH` order. */
export const NODE_BIN = "/usr/bin/node";

/** The global pnpm, pinned to the version the repo's `packageManager` names (the test checks they match), so a rebuild never moves to a new major. */
export const PNPM_VERSION = "11.29.0";

/**
 * The base image ships its own Node (an older one) in `/usr/local`, ahead of nodesource's `/usr/bin` in every `PATH` we use,
 * including the tenant one. Once nodesource is installed these remove the base image's copy, so there is one Node on disk.
 */
export const REMOVE_BASE_NODE_COMMANDS = [
  "rm -f /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack",
  "rm -rf /usr/local/lib/node_modules /usr/local/include/node",
  "find /usr/local/bin -xtype l -delete",
];

/**
 * A script that fails unless `node`, `npm` and `npx` resolve to `/usr/bin` and `node -v` is Node `NODE_MAJOR`, both under the build step's own `PATH`
 * (root or the template user, depending on where it runs) and under the tenant `PATH`, and unless `pnpm -v` is `PNPM_VERSION`.
 */
export const NODE_CHECK_SCRIPT = [
  "set -eu",
  `for p in "$PATH" ${shellQuote(TENANT_PATH)}; do`,
  '  v=$(env -i PATH="$p" node -v)',
  `  case "$v" in v${NODE_MAJOR}.*) ;; *) echo "Expected Node ${NODE_MAJOR} under PATH=$p, got $v" >&2; exit 1 ;; esac`,
  "  for b in node npm npx; do",
  '    r=$(env -i PATH="$p" sh -c "command -v $b")',
  '    [ "$r" = "/usr/bin/$b" ] || { echo "Expected $b at /usr/bin/$b under PATH=$p, got $r" >&2; exit 1; }',
  "  done",
  '  pv=$(env -i PATH="$p" pnpm -v)',
  `  [ "$pv" = ${shellQuote(PNPM_VERSION)} ] || { echo "Expected pnpm ${PNPM_VERSION} under PATH=$p, got $pv" >&2; exit 1; }`,
  "done",
].join("\n");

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
      ...REMOVE_BASE_NODE_COMMANDS,
      `${NODE_BIN} /usr/bin/npm install -g pnpm@${PNPM_VERSION}`,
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
  .runCmd(`sh -c ${shellQuote(NODE_CHECK_SCRIPT)}`, { user: "root" })
  .runCmd(`mkdir -p ${path.posix.dirname(PN_RUNNER_BUNDLE)}`, { user: "root" })
  .copy(PN_RUNNER_DIST, PN_RUNNER_BUNDLE, { user: "root", mode: 0o755 })
  .runCmd(
    `printf '%s\\n' '#!/bin/sh' 'exec ${NODE_BIN} ${PN_RUNNER_BUNDLE} "$@"' > ${PN_RUNNER_BIN} && chmod 755 ${PN_RUNNER_BIN}`,
    { user: "root" },
  )
  .runCmd(`bash -c ${shellQuote(stripSudoScript(TEMPLATE_USER))}`, { user: "root" })
  .setUser(TEMPLATE_USER)
  .runCmd(`sh -c ${shellQuote(NODE_CHECK_SCRIPT)}`)
  .setWorkdir(`/home/${TEMPLATE_USER}`);
