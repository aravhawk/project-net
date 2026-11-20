# pn-runner

The program that runs a builder agent run inside an E2B sandbox: Ship It (and Remix) builds and publishes an app, Launch Kit reads a repository and makes a README, a demo GIF, covers and launch posts. The protocol is in [docs/agents-protocol.md](../../docs/agents-protocol.md) (the Runner and Launch Kit run sections); this is how to work on it.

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
| `src/main.ts` | The entry: reads `run.json`, wires the sender and the Pi sessions, runs Ship It or (for `agent: "launch_kit"`) Launch Kit, sets the exit code. |
| `src/run.ts` | The whole flow: edit setup, plan, loop, build with fixes, preview, screenshot, deploy, source, `done` or `error`. |
| `src/pi.ts` | The only file that imports the Pi SDK: the `pn` provider (`<proxyUrl>/v1`, role names as model ids) and the `complete_step` tool. |
| `src/loop.ts`, `src/guard.ts` | The build loop, the step checklist, the loop detector, the caps and the one rescue handoff. |
| `src/event-map.ts` | Pi session events to `AgentEvent`s (tool rows, file patches, reasoning, messages, throttled logs). |
| `src/sender.ts` | The buffered, ordered, retrying event sender. |
| `src/deploy.ts`, `src/source.ts`, `src/http.ts` | Upload to the apps Worker (files, then the source staged for the version, then the commit), the source tarball (system `tar`), retrying fetch. |
| `src/base-path.ts` | Finds addresses that start with a slash in the built pages and stylesheets, which would not load from the app's own folder. |
| `src/screenshot.ts`, `src/static-server.ts`, `src/exec.ts` | Playwright, the preview server, command running. |
| `src/testing/fake-llm.ts`, `png.ts`, `world.ts` | The OpenAI compatible fake (streams, or answers one JSON body when `stream` is not true), a PNG maker for frames, and the local stand-in for the proxy and the apps Worker. |

### Launch Kit files

| File | Does |
| --- | --- |
| `src/launch-kit.ts` | The whole run: plan, clone, read, demo, chart, README, posts, then `done` or `error`. |
| `src/launch-kit-stage.ts` | One Pi session of a stage, through the same `AgentLoop` as Ship It (event mapping, guard, the one rescue, 402 handling) with its own prompts. |
| `src/launch-kit-prompts.ts` | The prompts of the read, demo and README sessions and the posts call. |
| `src/clone.ts` | The clone address rule, the shallow clone and the deepening of it to the chart's period, with the token passed to git through its environment. |
| `src/scrub.ts` | Removes the tokens (every spelling) from every event before it is sent. |
| `src/env.ts` | The environment allowlist for the member's code. |
| `src/facts.ts`, `src/demo.ts` | Validation of `.pn/facts.json` and `.pn/demo.json`, and running the member's install, app and Playwright script. |
| `src/gif.ts`, `src/chart.ts` | Frames, covers and the ffmpeg GIF; the commit week buckets and the SVG chart. |
| `src/posts.ts`, `src/complete.ts` | The posts call, its validation and its one retry; one plain completion through the proxy. |
| `src/artifacts.ts` | `PUT <appsUrl>/_artifact/<slug>/<name>`. |

## Launch Kit

`config.agent === "launch_kit"` makes `main.ts` call `runLaunchKit` instead of `runShipIt`. It needs `config.launchKit` (`parseRunnerConfig` refuses a missing or malformed one, and a clone URL that is not `https://github.com/<repo>.git`). Nothing is deployed and nothing is pushed: the token is a read only installation token, and results leave only as events and artifact uploads.

The plan is fixed, with one step for each output asked for: `read` (always), `demo` (gif or cover), `chart` (cover), `readme`, `posts`. The runner sends it first and sends it again, without a step, when the repository is not a web app (no `demo`) or its history is too short for a chart (no `chart`).

1. **Read.** `git clone --depth 100 --single-branch` into `<cwd>/repo`. The token is in git's environment (`GIT_CONFIG_*`, a header for github.com only), so it is in no argument and not in `.git/config`. A Pi session (role `read`) writes `.pn/facts.json`. `.pn/` is excluded from git and its file events are not sent.
2. **Demo** (only when the facts say it is a web app). A Pi session (role `build`) writes `.pn/demo.json` (`install`, `start`, `readyPath`) and `.pn/demo.mjs`. The runner installs (3 minutes), starts the app on the first free port of `config.ports` with `PORT` set, waits up to 60 seconds for `readyPath`, runs the script (90 seconds), and kills the app's process group. **The member's code runs with an environment built from an allowlist** (`PATH`, `HOME`, `LANG`, `TERM`, `NODE_ENV`, `PORT`, `PN_DEMO_URL`, and for the script `PN_PLAYWRIGHT`, the path of the installed Playwright package, and `PLAYWRIGHT_BROWSERS_PATH`), with no credential passed in that environment. Project code still shares the runner's Linux identity and can access its temporary run credentials. The script imports Playwright with `await import(process.env.PN_PLAYWRIGHT)`. Frames under 6 KB count as blank. `demo.gif` is built with ffmpeg (palette, 800 px wide, 1.2 seconds a frame, narrower and then fewer frames until it is under 6 MB). `cover-1.png` and `cover-2.png` are the two largest different frames.
3. **Chart** (only with ten commits in at least three ISO weeks of the last 26): commits per week as a plain SVG, screenshotted to `chart.png` with Playwright. The clone is shallow, so before counting the runner runs `git fetch --shallow-since=<Monday of the oldest week>` (the token again in git's environment) and then counts with `git log --since` piped through `sort | uniq -c`, which gives a few lines per period however busy the repository is (a command result keeps only its last 32 KB). The chart therefore never counts a sample as the whole period. When the period holds no commit the chart is dropped; when the history cannot be fetched it is skipped and named in the summary.
4. **README.** A Pi session (role `write`) rewrites `README.md`. Over 100 KB, the same session is asked twice to shorten it. A `file` event carries the patch when the inputs fit the diff limits. The `readme` artifact (`readme.md`) carries the whole draft.
5. **Posts.** One plain non streaming call, `model: "write"`, through `<proxyUrl>/v1/chat/completions`. The answer is checked in code (2 to 4 sentences, X at most 270 characters ending with the repository address, LinkedIn 600 to 1200 characters, no emoji, hashtags, exclamation marks or long dashes). One retry sends the violations back, and neither call starts, nor runs longer than what is left, once the run's time is spent (the GIF encodings follow the same rule); after that the `posts` artifact (`posts.json`) is dropped and the summary says so.

File artifacts (`demo.gif`, `cover-1.png`, `cover-2.png`, `chart.png`) are uploaded before the event that names them. Every event passes through `scrubEvent`, so a token that leaks into a model's output or a command's output never leaves the sandbox. An output that cannot be made is skipped with a log line and named in the `done` summary. The run is done when at least one output exists and an error otherwise. Every stage, Pi or not, is bound by the one run deadline (`caps.minutes`): the plan stages check it before they start, and the posts call, the GIF encodings, the chart's history fetch and the demo take their timeouts from what is left. A 402 from the proxy ends the run at once with `retryable: false`. The step cap and the loop guard are shared by every Pi session of the run (idle limit 25 calls instead of 15, because reading is mostly looking), and there is one rescue for the whole run.

Test only: `RUNNER_LAUNCH_KIT_SOURCE` is a local git repository that a Launch Kit run clones instead of GitHub. The address rule is still checked first.

## Tests

Most files have a unit test next to them. `src/launch-kit.e2e.test.ts` runs `runLaunchKit` against a local git repository with the fake model, the apps Worker's own handler on a fake R2 and a real Pi session, and again through the bundled binary; it uses real git and real ffmpeg (a stand-in for the ffmpeg command is used for a second run of the main case, so that case also runs where ffmpeg is missing). The Playwright script and the chart screenshot are the parts it replaces: the model's demo script writes prepared frames, and the chart screenshot is a stub, because Chromium is not installed for Playwright in CI. `screenshot.test.ts` is the only test that drives Chromium, and it is skipped without it. `src/e2e.test.ts` starts one local server that imitates the LLM proxy (scripted streaming chat completions, the events endpoint) and runs the apps Worker's own handler on a fake R2, then runs the real runner against a temporary project with a real Pi session, and again as the bundled binary. The test project builds with a script in the project itself (`RUNNER_BUILD_COMMAND`), so nothing touches the network. Those tests are skipped when the package is not installed; `screenshot.test.ts` is skipped when Playwright has no Chromium.
