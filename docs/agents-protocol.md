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

- **Run token**, `v1.run.<runId>.<exp>.<hmac>`, minted by the app when a run starts (TTL 70 minutes) and put in the sandbox environment as `PN_RUN_TOKEN`. It reaches the tenant through a file (`~/.pn-run-token`, mode 0400, owned by the tenant) that the tenant's shell reads into the variable and deletes, never on a command line, because every process in a shared sandbox can list the others' command lines. It authenticates the sandbox to the LLM proxy for model calls and events.
- **Deploy token**, `v1.deploy.<slug>.<exp>.<hmac>`, minted by the app when a run reaches deploy (TTL 15 minutes). It authenticates uploads to one app slug on the member-apps Worker.
- **Signed body**, headers `x-pn-timestamp` (ms) and `x-pn-signature` (hex HMAC-SHA256 of `<timestamp>.<raw body>` with `AGENT_PROXY_SECRET`), on every call between the Workers and the app. Skew allowed: 5 minutes.

## LLM proxy Worker (`cloudflare/llm-proxy`)

Public routes, all with `Authorization: Bearer <run token>`:

- `POST /v1/chat/completions`: an OpenAI-compatible request whose `model` is a **role** (`plan`, `build`, `read`, `write`, `write_formal`, `rescue`), never a provider model. Steps:
  1. Verify the token, take the run id.
  2. `POST {PN_APP_URL}/api/agents/internal/authorize` (signed) with `{ runId, role }`. The app answers `{ allowed: true, route: { model, effort, fallbacks: [{ model, effort }] } }` or `{ allowed: false, reason, message }` (budget spent, run cancelled or finished, or the member is no longer active: reason `ineligible`). On `allowed: false` return `402` with an OpenAI-style error body whose `message` is the app's message.
  3. Rewrite `model` and `reasoning_effort`, force `stream_options.include_usage = true` when streaming, drop `n` and `max_completion_tokens` and set `max_tokens` to 32,000 (`limitGoBody` in `lib/agents/go-client.ts`: a ceiling so one call cannot spend a large share of the pool, and a floor because DeepSeek can spend a small budget on reasoning alone), add `User-Agent: projectnet-agents/1.0` and `x-opencode-session: <runId>`, forward to `https://opencode.ai/inference/go/openai/v1/chat/completions` with `Authorization: Bearer <OPENCODE_GO_API_KEY>`. On 429 or 5xx before any byte of the answer was sent, retry once with each fallback in order.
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
- `POST /_deploy/<slug>/<version>/commit`: body `{ files: number }` must match what was uploaded; writes `apps/<slug>/live.json` `{ version, previous?, files, bytes, deployedAt }` so the new version goes live at once, then deletes versions other than the new one and the previous one. The manifest also names the `previous` version, and a missing file under `/assets/` is looked up in it by its exact path: a page cached from before a deploy, or a tab still open, keeps loading its hashed files, including chunks it had not fetched yet. Pages never fall back to the previous version.
- `DELETE /_deploy/<slug>` signed with a signed body (not a token): removes every object of the app (unpublish, account deletion, moderation).

Slugs are `[a-z0-9][a-z0-9-]{2,38}`; `_deploy`, `www`, `api`, `admin` and other reserved words are refused.

## Events (`lib/agents/events.ts`)

The runner posts a stream of `AgentEvent` values; the app stores them in `agent_events` (`seq`, `kind`, `payload`) and the run page folds them with `lib/agents/run-view.ts`. Links in events (`preview.url`, `screenshot.url`, `done.liveUrl`, `done.repoUrl`) must be `https:`. A run is failed when it stores more than 5,000 events or 20 MB of payloads, or when it has completed its step cap (`STEP_CAPS`) and sends more work; a batch that carries `done` or `error` is always stored.
