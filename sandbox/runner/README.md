# pn-runner

The program that runs a builder agent run inside an E2B sandbox. The protocol is in [docs/agents-protocol.md](../../docs/agents-protocol.md) (the Runner section); this is how to work on it.

It is its own package and not a dependency of the app: the Pi coding agent SDK and esbuild are installed here, with their own lockfile. Its source imports the shared pure files `lib/agents/events.ts`, `runner-config.ts` and `models.ts`, and `cloudflare/member-apps/src/serve.ts` (for content types), by relative path.

```bash
pnpm --dir sandbox/runner install --frozen-lockfile
pnpm --dir sandbox/runner typecheck
pnpm --dir sandbox/runner build            # dist/pn-runner.mjs, one ES module with the Pi SDK inside (not committed)
pnpm vitest run sandbox/runner --pool=forks --maxWorkers=1     # from the repository root
```

Run it by hand in an empty folder, with the run token in the environment and a `run.json` shaped like `RunnerConfig`:

```bash
PN_RUN_TOKEN=<run token> node sandbox/runner/dist/pn-runner.mjs run.json
```

## Layout

| File | Does |
| --- | --- |
| `src/main.ts` | The entry: reads `run.json`, wires the sender and the Pi sessions, sets the exit code. |
| `src/run.ts` | The whole flow: edit setup, plan, loop, build with fixes, preview, screenshot, deploy, source, `done` or `error`. |
| `src/pi.ts` | The only file that imports the Pi SDK: the `pn` provider (`<proxyUrl>/v1`, role names as model ids) and the `complete_step` tool. |
| `src/loop.ts`, `src/guard.ts` | The build loop, the step checklist, the loop detector, the caps and the one rescue handoff. |
| `src/event-map.ts` | Pi session events to `AgentEvent`s (tool rows, file patches, reasoning, messages, throttled logs). |
| `src/sender.ts` | The buffered, ordered, retrying event sender. |
| `src/deploy.ts`, `src/source.ts`, `src/http.ts` | Upload to the apps Worker (files, then the source staged for the version, then the commit), the source tarball (system `tar`), retrying fetch. |
| `src/base-path.ts` | Finds addresses that start with a slash in the built pages and stylesheets, which would not load from the app's own folder. |
| `src/screenshot.ts`, `src/static-server.ts`, `src/exec.ts` | Playwright, the preview server, command running. |
| `src/testing/fake-llm.ts` | An OpenAI compatible streaming fake for the end to end test. |

## Tests

Most files have a unit test next to them. `src/e2e.test.ts` starts one local server that imitates the LLM proxy (scripted streaming chat completions, the events endpoint) and runs the apps Worker's own handler on a fake R2, then runs the real runner against a temporary project with a real Pi session, and again as the bundled binary. The test project builds with a script in the project itself (`RUNNER_BUILD_COMMAND`), so nothing touches the network. Those tests are skipped when the package is not installed; `screenshot.test.ts` is skipped when Playwright has no Chromium.
