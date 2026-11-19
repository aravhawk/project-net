import { Template } from "e2b";
import { shellQuote } from "../../lib/agents/sandbox/shell";
import { NPM_CACHE_SEED, TEMPLATE_USER, stripSudoScript } from "../../lib/agents/sandbox/tenancy";

/** Node major version baked into the image. */
export const NODE_MAJOR = 24;

/** Where Chromium lives, readable by every tenant user. */
export const PLAYWRIGHT_BROWSERS_PATH = "/opt/pw-browsers";

/** Packages a typical Ship It build installs, fetched once so a run's `npm install` is served from the cache. */
export const WARM_PACKAGES = ["react", "react-dom", "vite", "@vitejs/plugin-react", "typescript", "eslint", "serve", "playwright"];

/**
 * The sandbox every builder run starts from (docs/agents.md sections 3 and 7a): Node, pnpm, a warm npm cache and
 * Playwright with Chromium. The last step strips sudo from the template user (docs/agents.md section 7b), so it must stay
 * last. Per-run tenant users are created at run time with `addTenantScript`, not here.
 */
export const template = Template()
  .fromBaseImage()
  .runCmd(
    [
      "apt-get update",
      "apt-get install -y --no-install-recommends ca-certificates curl git gnupg quota util-linux procps",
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
      "cd /tmp/warm && npx playwright install --with-deps chromium",
      "rm -rf /tmp/warm",
      `chmod -R a+rX ${PLAYWRIGHT_BROWSERS_PATH} ${NPM_CACHE_SEED}`,
    ],
    { user: "root" },
  )
  .runCmd(`bash -c ${shellQuote(stripSudoScript(TEMPLATE_USER))}`, { user: "root" })
  .setUser(TEMPLATE_USER)
  .setWorkdir(`/home/${TEMPLATE_USER}`);
