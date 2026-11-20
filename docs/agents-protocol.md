# Agent protocol

How the pieces of the builder agents talk to each other (see [agents.md](agents.md) sections 3, 7a and 7b for why). This file is the contract: change it with the code on both sides.

```
member browser ──▶ PN app (Netlify) ──creates run, starts sandbox──▶ E2B sandbox (Pi loop, runner)
                        ▲                                               │ model calls, events (run token)
                        │ signed internal calls                         ▼
                        └──────────────────────────────  LLM proxy (Cloudflare Worker) ──▶ OpenCode Go
                                                                        
sandbox ──deploy token──▶ member-apps Worker (Cloudflare, R2) ──▶ `<slug>.<APPS_DOMAIN>` or `<workers.dev>/<slug>`
```

## Secrets and who holds them

| Secret | Held by | Never in |
| --- | --- | --- |
| `OPENCODE_GO_API_KEY` | LLM proxy Worker | the app, the sandbox |
| `AGENT_PROXY_SECRET` | the app, both Workers | the sandbox (it only holds tokens derived from it) |
| `E2B_API_KEY` | the app | the sandbox, the Workers |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | the app | the sandbox, the Workers |

## Tokens and signatures (`lib/agents/signing.ts`)

- **Run token**, `v1.run.<runId>.<exp>.<hmac>`, minted by the app when a run starts (TTL 70 minutes) and put in the sandbox environment as `PN_RUN_TOKEN`. It authenticates the sandbox to the LLM proxy for model calls and events.
- **Deploy token**, `v1.deploy.<slug>.<exp>.<hmac>`, minted by the app when a run reaches deploy (TTL 15 minutes). It authenticates uploads to one app slug on the member-apps Worker.
- **Signed body**, headers `x-pn-timestamp` (ms) and `x-pn-signature` (hex HMAC-SHA256 of `<timestamp>.<raw body>` with `AGENT_PROXY_SECRET`), on every call between the Workers and the app. Skew allowed: 5 minutes.

## LLM proxy Worker (`cloudflare/llm-proxy`)

Public routes, all with `Authorization: Bearer <run token>`:

- `POST /v1/chat/completions`: an OpenAI-compatible request whose `model` is a **role** (`plan`, `build`, `read`, `write`, `write_formal`, `rescue`), never a provider model. Steps:
  1. Verify the token, take the run id.
  2. `POST {PN_APP_URL}/api/agents/internal/authorize` (signed) with `{ runId, role }`. The app answers `{ allowed: true, route: { model, effort, fallbacks: [{ model, effort }] } }` or `{ allowed: false, reason, message }` (budget spent, run cancelled or finished, or the member is no longer active: reason `ineligible`). On `allowed: false` return `402` with an OpenAI-style error body whose `message` is the app's message.
  3. Rewrite `model` and `reasoning_effort`, force `stream_options.include_usage = true` when streaming, add `User-Agent: projectnet-agents/1.0` and `x-opencode-session: <runId>`, forward to `https://opencode.ai/inference/go/openai/v1/chat/completions` with `Authorization: Bearer <OPENCODE_GO_API_KEY>`. On 429 or 5xx before any byte of the answer was sent, retry once with each fallback in order.
  4. Stream the answer back unchanged (no buffering of the whole body).
  5. After the stream ends, in `ctx.waitUntil`, `POST {PN_APP_URL}/api/agents/internal/usage` (signed) with `{ runId, callId, role, model, usagePct, tokens: { in, out, cacheRead, cacheWrite }, latencyMs, status }`. `callId` is chosen once per model call (a UUID) and sent unchanged on every retry of the report: the app stores a `(runId, callId)` pair once and ignores a repeat, so a report whose answer was lost can be sent again without charging twice. `usagePct` is Go's `opencode.allowance` (look for it at the top level of the final JSON or chunk, then under `usage`; it is a share of the pool as a percentage). If a response has no allowance (the provider was unreachable, the call failed, or the answer carried no usage), send `usagePct: null`: the app stores the call as unreported with its status and tokens and debits the member nothing. There are no estimates in the ledger.
- `POST /events`: body `{ batchId, events: AgentEvent[] }` (`lib/agents/events.ts`, at most 50 per call, 256 KB). `batchId` is 8 to 64 letters, digits, hyphens or underscores (a UUID fits): the runner picks it once per batch and sends the same one when it resends the batch after a `502`. The Worker verifies the token and forwards the batch, with its `batchId`, signed to `POST {PN_APP_URL}/api/agents/internal/runs/<runId>/events`. Returns 204. A batch sent without a `batchId` is stored every time it arrives, so a runner that retries must send one.
- `GET /health`: `{ ok: true }`.

Bindings and vars: secrets `OPENCODE_GO_API_KEY`, `AGENT_PROXY_SECRET`; vars `PN_APP_URL`, `GO_BASE_URL` (default above).

## Internal app routes (`app/api/agents/internal/*`, signed body, no cookies)

- `POST /authorize`, `POST /usage` as above.
- `POST /runs/[id]/events` with `{ batchId?, events: AgentEvent[] }`: appends to `agent_events`, updates run status and step count, and on a `done` or `error` event finishes the run. A `batchId` already stored for the run is acknowledged and changes nothing (`agent_event_batches`, checked and written in the same transaction as the events).

## Member-apps Worker (`cloudflare/member-apps`)

Serving (no cookies, ever):

- Subdomain mode (`APPS_MODE=subdomain`, `APPS_DOMAIN=pnapps.example`): `https://<slug>.<APPS_DOMAIN>/<path>`.
- Path mode (`APPS_MODE=path`, the free workers.dev option): `https://<worker>.<account>.workers.dev/<slug>/<path>`.
- A request maps to the R2 object `apps/<slug>/<version>/<path>`, where `<version>` is read from `apps/<slug>/live.json`. A path without a file extension that has no object falls back to `index.html` (single page apps). Unknown slug or missing file: a plain 404 page. Response headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: frame-ancestors <PN_APP_URL>`, correct content types, `Cache-Control: public, max-age=60` for HTML and `public, max-age=31536000, immutable` for files under `/assets/`.

Deploy (`Authorization: Bearer <deploy token>`, the token's subject must equal the slug):

- `PUT /_deploy/<slug>/<version>/<path>`: stores one file (2 MB each, 25 MB total, 500 files per version; paths are normalised and may not contain `..`).
- `POST /_deploy/<slug>/<version>/commit`: body `{ files: number }` must match what was uploaded; writes `apps/<slug>/live.json` `{ version, previous?, files, bytes, deployedAt }` so the new version goes live at once, then deletes versions other than the new one and the previous one (and their source). The manifest also names the `previous` version, and a missing file under `/assets/` is looked up in it by its exact path: a page cached from before a deploy, or a tab still open, keeps loading its hashed files, including chunks it had not fetched yet. Pages never fall back to the previous version. The body may also carry `source: true`, which makes the commit answer `409 source_missing` unless the source of this version was staged first.
- `DELETE /_deploy/<slug>` signed with a signed body (not a token): writes a tombstone (`deleted/<slug>`), then removes every object of the app, every saved source of it included; the slug answers `410 app_deleted` to uploads, source saves and commits from then on (unpublish, moderation, and account deletion: erasing an account calls it for each app slug in the member's runs before the runs are deleted, and a failure rolls the erasure back so it is retried).

Source (same host rules as `/_deploy`: the apex or workers.dev host only, never an app host; same bearer token rule, the token's subject must equal the slug in the URL):

- `PUT /_source/<slug>/<version>`: stages the source of a version that is not live yet. The body is a `.tar.gz` of the project (without `node_modules`, `dist` and `.git`), at most 5 MB. Stored at R2 key `private/<slug>/<version>/source.tgz`. Answers `204`. `400` when the body is not gzip, `409` when the version is live, `413` over 5 MB. Takes a deploy token only.
- `GET /_source/<slug>`: answers `200` with `content-type: application/gzip` for the source of the version that is live now, or `404` when it has none. Files and source are named by the same `live.json`, so a reader never sees one version's files with another's source. It also takes a `source` token (read only, subject = slug), which `PUT` and `/_deploy` refuse.
- An edit's runner reads with `config.source.token` (a token for the source app's slug) and writes with `config.deployToken` (a token for the app it publishes). For an edit these are the same slug and the token is a deploy token; for a remix they differ, and the source token is a `source` token, so a remix can copy the original but never write to it.

Artifacts (files a run makes for its member, which are not part of an app):

- `PUT /_artifact/<slug>/<name>` stores the body (8 MB at most) at R2 key `artifacts/<slug>/<name>` (outside `apps/` and `private/`, so an R2 lifecycle rule on the `artifacts/` prefix can delete them after 30 days without touching saved source) and answers `204`. `GET /_artifact/<slug>/<name>` answers `200` with the stored bytes, a content type from the extension and `cache-control: no-store`, or `404`. Both take the deploy token whose subject is the slug (the runner writes with its own; the app mints one to read for a member). `<name>` is `[a-z0-9][a-z0-9._-]{0,59}`. Same host rules as `/_deploy`. The signed delete of the app removes them too.

Slugs are `[a-z0-9][a-z0-9-]{2,38}`; `_deploy`, `www`, `api`, `admin` and other reserved words are refused.

## Runner (`sandbox/runner`, installed in the sandbox as `pn-runner`)

`pn-runner <path to run.json>` runs one Ship It run in its working directory (the tenant's `app` folder). `run.json` is a `RunnerConfig` (`lib/agents/runner-config.ts`); the run token is the `PN_RUN_TOKEN` environment variable. A relative path is looked up in the working directory first, then in `$HOME`. Exit code 0 means the app is live and `done` was sent; 1 means the run failed, after an `error` event whenever the proxy could be reached (a bad `run.json` or a missing token exits 1 with only a line on stderr).

Model calls use the Pi coding agent SDK (`@earendil-works/pi-coding-agent`) with one OpenAI compatible provider at `<proxyUrl>/v1`, the run token as its key and the role names `plan`, `build` and `rescue` as model ids. Pi's `bash`, `read`, `write` and `edit` tools run in the sandbox. The flow:

1. **Edit only.** Download `GET <appsUrl>/_source/<source.slug>` with `source.token`, unpack it, run `npm install`.
2. **Plan.** One call with no tools (role `plan`; role `build` for an edit) that answers a JSON checklist of 3 to 6 steps (1 to 3 for an edit). Events: `status` "Planning", `reasoning`, then `plan` and `step` active.
3. **Build loop.** A Pi session with role `build` and a `complete_step(stepId)` tool that emits `step` events. Tool calls become `tool` events (kind `bash`, `install`, `git`, `read`, `write`, `edit` or `search`, with label, detail, duration, error and truncated output), writes and edits also `file` events with a unified patch, command output `log` events (at most ten a second), streamed text `message` events. Caps come from `caps` (steps are tool calls, minutes are wall clock). Three identical calls in a row, or fifteen calls with no file changed, hand the work once to a fresh session with role `rescue`; a second loop, or a cap, stops the run with an `error`. A model call answered 402 means the member's usage is spent: `error` with `retryable: false`. Any other model failure is retryable.
4. **Build.** `npm run build` (up to two fixes sent back into the loop, then the rescue if it was not used yet) must leave `dist/index.html`. An app is served from its own folder (`<workers.dev>/<slug>/` in path mode), so the pages and stylesheets in `dist` must use relative addresses: the build prompt requires Vite's `base: "./"`, and a build whose `.html` or `.css` files hold an address that starts with one slash (`/assets/app.js`) is sent back into the loop like a failed build.
5. **Publish.** Serve `dist` on the first free port of `ports`, emit `preview` with `previewUrl` when there is one (`reload: true` for an edit), screenshot the page at 1280 by 800 with Playwright into `dist/_pn/cover.png`, pack the project (without `node_modules`, `dist`, `.git`) as a `.tar.gz` of at most 5 MB (over the limit it drops lockfiles and tries again, then fails with a plain error, before anything is published), `PUT` every file of `dist` to `/_deploy/<slug>/<version>/<path>`, `PUT` the source to `/_source/<slug>/<version>`, then `POST` the commit with `source: true`, then emit `screenshot` with `<appUrl>_pn/cover.png` (it only resolves once the version is live, so it is sent after the commit). Only the commit changes what people see, so any failure before it leaves the live app and its saved source as they were, and the error says the app is unchanged or not live. A failed screenshot is logged and skipped; it never fails the run.
6. `done` with `liveUrl` = `appUrl` and a one sentence summary.

Events go to `POST <proxyUrl>/events` (bearer run token, `{ events }`, at most 50 and 240 KB a call) in batches every 250 ms. A 5xx, a 429 or a network error is retried with a doubling delay before anything later is sent, so order holds; text chunks of one block and consecutive log lines are joined while they wait, but never past what the app accepts for one event (reasoning and log text 4,000 characters, a message 8,000); longer text is cut into several events, keeping the block id and putting `done` and `ms` on the last piece only. A batch that fails for two minutes, or that the proxy refuses with another 4xx, is dropped and logged to stderr, and the run goes on. The runner flushes before it exits and waits at most 20 seconds for that.

Two variables exist only for tests: `RUNNER_BUILD_COMMAND` replaces `npm run build` and `RUNNER_INSTALL_COMMAND` replaces the install of an edit.

## Launch Kit run (`agent: "launch_kit"`)

A Launch Kit run reads a public GitHub repository the member owns and makes up to four things: a new README, a demo GIF, covers and launch posts. It gets `config.launchKit` (`lib/agents/runner-config.ts`): the repo, its default branch, a clone URL and a GitHub App installation token that can only **read this one repository** (`contents: read`, an hour long). The sandbox never holds a token that can write and never holds the app key. The run's `slug` is `lk-` and the whole run id without hyphens (35 characters, `launchKitSlug` in `lib/agents/runner-launch.ts`); it is used only for artifacts, as the storage path `artifacts/<slug>/` and the subject of the run's tokens, so it must be unique per run and never a prefix of the id. Nothing is deployed and `appUrl` is unused. When the run leaves the queue the app asks GitHub again whether the repository is still public, still the member's own, not a fork and not archived, and still shared with the app; if not, it ends the run with the reason and mints no token.

Results leave as `artifact` events (`lib/agents/events.ts`). Text ones carry the text: `readme` (the whole new README.md, at most 100 KB) and `posts` (JSON `{ "pn": string, "x": string, "linkedin": string }`). File ones (`gif`, `cover`, `chart`) are uploaded first with `PUT <appsUrl>/_artifact/<slug>/<name>` and the event names the file (`demo.gif`, `cover-1.png`, `chart.png`) with its size. The app shows them on the run page and, when the member clicks "Open pull request", reads the README and GIF back and commits them with its own installation token (the sandbox never pushes). `done` closes the run with a one sentence summary and no `liveUrl`.

## Portfolio job (`POST <proxyUrl>/portfolio`)

A Portfolio run has no sandbox. The app creates the run (already `running`), mints a run token and posts the job to the LLM proxy Worker through a Netlify background function (`POST /.netlify/functions/portfolio-background`, same bearer run token and body; it answers 202 at once and runs up to 15 minutes, which a server action cannot: Netlify stops it at 60 seconds and the Worker only keeps going about 30 seconds after its caller hangs up). The function checks the token, forwards the body to the Worker as `POST <proxyUrl>/portfolio` with `Authorization: Bearer <run token>`, stays on the line until the Worker ends the response, and posts a signed `error` event to the app if the Worker cannot be reached. When the shared pool's five hour window is over its limit the run is created `queued` instead of `running`, and the maintenance pass starts it (sources gathered again) once the pool clears. Body (at most 256 KB), parsed by `parsePortfolioJob`: `{ format: "common_app" | "resume" | "science_fair", target: string | null, maxLines, sources: [{ id: "S1", kind: "project" | "research" | "update" | "commit", label, text, url }] }`. The Worker answers 200 with a streaming body of newlines until the job ends, so its invocation lives as long as the background function listens (400 `invalid_job` for a bad body, 401 for a bad token). The job makes one non-streaming call on the `write_formal` role (a second only when the first answer breaks a rule), authorizes and reports usage exactly like a chat call, and posts events to the app the way `/events` does: a `plan` of three steps, `step`s, `status` verbs, one `artifact` of type `portfolio` named `portfolio.json` whose text is `{ format, lines: [{ text, sources: ["S1"] }], sources: [{ id, kind, label, url }] }`, then `done`; or an `error` (not retryable when the member's usage is spent).

## Events (`lib/agents/events.ts`)

The runner posts a stream of `AgentEvent` values; the app stores them in `agent_events` (`seq`, `kind`, `payload`) and the run page folds them with `lib/agents/run-view.ts`.
