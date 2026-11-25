# Builder sandbox template

The E2B template every builder agent run starts from: Node 24 (the only Node in the image), pnpm (pinned to the repo's `packageManager` version), git and ffmpeg (Launch Kit clones the member's repository with git and builds the demo GIF with ffmpeg), a warm npm cache (`/opt/npm-cache-seed`),
Playwright with Chromium (`/opt/pw-browsers`, with the `playwright` package installed globally), and the runner
(`/usr/local/bin/pn-runner`, built from [`sandbox/runner`](../runner/README.md)). The template user (`user`) has its sudo rights stripped as the last step,
using `stripSudoScript` from `lib/agents/sandbox/tenancy.ts`, so code that runs as a tenant cannot become root.

The definition is in `template.ts`. E2B now defines templates in code and builds them with the SDK; this folder does not use
`e2b.toml` or a Dockerfile.

## What to run

Needs one value: `E2B_API_KEY`, from the E2B dashboard, API keys. `E2B_TEMPLATE` is optional and defaults to `pn-builder`,
which is what the app expects. Sizing is fixed in `build.ts`: 2 vCPU and 4 GB, as docs/agents.md section 7a asks.

```bash
pnpm install
pnpm --dir sandbox/runner install --frozen-lockfile
pnpm --dir sandbox/runner build        # writes sandbox/runner/dist/pn-runner.mjs, which the template copies in
E2B_API_KEY=<your key> pnpm tsx sandbox/template/build.ts
```

`build.ts` stops with that same instruction when the bundle is missing. The runner is its own package (not a dependency of
the app), so it has its own install.

The build downloads Node, packages and Chromium, so allow several minutes. It prints the template id when it finishes.
Then set `E2B_API_KEY` (and `E2B_TEMPLATE` if you changed the name) in the app's environment on Netlify.

Rebuild after changing `template.ts`, the tenant `PATH`, `WARM_PACKAGES`, `lib/agents/sandbox/tenancy.ts` (the sudo script is baked in) or anything under `sandbox/runner` (the bundle is baked in).
Re-running with the same name publishes a new build of the same template.

## One Node

The E2B base image ships an older Node in `/usr/local/bin` (with npm, npx, corepack and `/usr/local/lib/node_modules`), and every `PATH` we use, the tenant one in `lib/agents/sandbox/tenancy.ts` included, lists `/usr/local/bin` before `/usr/bin`, where the nodesource package puts Node 24. Left alone, `node` would be the old one. After installing nodesource the build deletes the base image's copy (`REMOVE_BASE_NODE_COMMANDS`), so Node 24 at `/usr/bin/node` is the only one and no `PATH` order can change that. The `pn-runner` launcher calls `/usr/bin/node` by absolute path. Global npm packages (`pnpm`, `playwright`) are installed after that, with the nodesource npm, so they land in `/usr/bin` too.

`pnpm` is installed at `PNPM_VERSION`, which the template test requires to equal the `packageManager` field in the root `package.json`. An unpinned `npm install -g pnpm` takes whatever is newest at build time (12.x when the repo is on 11.x), and a new major can change install defaults, so two template builds could install a member's dependencies differently. Bump both together.

The build fails (`NODE_CHECK_SCRIPT`) unless `node -v` is v24, `node`, `npm` and `npx` resolve to `/usr/bin`, and `pnpm -v` is the pinned version, under the tenant `PATH` and under the step's own `PATH`. It runs twice: as root before the runner is added, and as the template user as the last step.

## What it does not contain

- Any model access of its own. `pn-runner` is an ES module bundle (`/usr/local/lib/pn-runner/pn-runner.mjs`, with the Pi SDK
  inside) behind a two line launcher in `/usr/local/bin`; it reaches models only through the LLM proxy with the run token.
- Any secret. Per-run values (the run token) are passed when a run starts.
- Tenant users. `addTenantScript` creates two per run (the controller that runs the runner, and the worker that runs project code; the controller may `sudo` to the worker only, so `sudo` must be installed in the template), copies `/opt/npm-cache-seed` into the tenant's home, and
  `removeTenantScript` deletes it when the run ends.

## Checking a built template

```bash
# in a script or a REPL with E2B_API_KEY set
const sbx = await Sandbox.create("pn-builder")
await sbx.commands.run("node -v && pnpm -v && ls /opt/pw-browsers")   # Node 24, pnpm 11.29.0, chromium
await sbx.commands.run("env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin node -v")  # the tenant PATH: must also print v24
await sbx.commands.run("which -a node")                                 # exactly one line: /usr/bin/node
await sbx.commands.run("git --version && ffmpeg -version | head -n 1")  # both installed
await sbx.commands.run("sudo -n true")                                  # must fail
await sbx.commands.run("pn-runner")                                     # prints the usage line and exits 1
```
