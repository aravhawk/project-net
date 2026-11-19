# Builder sandbox template

The E2B template every builder agent run starts from: Node 24, pnpm, a warm npm cache (`/opt/npm-cache-seed`), and
Playwright with Chromium (`/opt/pw-browsers`). The template user (`user`) has its sudo rights stripped as the last step,
using `stripSudoScript` from `lib/agents/sandbox/tenancy.ts`, so code that runs as a tenant cannot become root.

The definition is in `template.ts`. E2B now defines templates in code and builds them with the SDK; this folder does not use
`e2b.toml` or a Dockerfile.

## What to run

Needs one value: `E2B_API_KEY`, from the E2B dashboard, API keys. `E2B_TEMPLATE` is optional and defaults to `pn-builder`,
which is what the app expects. Sizing is fixed in `build.ts`: 2 vCPU and 4 GB, as docs/agents.md section 7a asks.

```bash
pnpm install
E2B_API_KEY=<your key> pnpm tsx sandbox/template/build.ts
```

The build downloads Node, packages and Chromium, so allow several minutes. It prints the template id when it finishes.
Then set `E2B_API_KEY` (and `E2B_TEMPLATE` if you changed the name) in the app's environment on Netlify.

Rebuild after changing `template.ts`, `WARM_PACKAGES` or `lib/agents/sandbox/tenancy.ts` (the sudo script is baked in).
Re-running with the same name publishes a new build of the same template.

## What it does not contain

- The runner (`pn-runner`) and the Pi agent loop. They are added in the runner's own change; until then a sandbox from
  this template starts but has nothing to start for a run.
- Any secret. Per-run values (the run token) are passed when a run starts.
- Tenant users. `addTenantScript` creates one per run, copies `/opt/npm-cache-seed` into the tenant's home, and
  `removeTenantScript` deletes it when the run ends.

## Checking a built template

```bash
# in a script or a REPL with E2B_API_KEY set
const sbx = await Sandbox.create("pn-builder")
await sbx.commands.run("node -v && pnpm -v && ls /opt/pw-browsers")   # Node 24, pnpm, chromium
await sbx.commands.run("sudo -n true")                                  # must fail
```
