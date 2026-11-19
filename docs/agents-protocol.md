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
  2. `POST {PN_APP_URL}/api/agents/internal/authorize` (signed) with `{ runId, role }`. The app answers `{ allowed: true, route: { model, effort, fallbacks: [{ model, effort }] } }` or `{ allowed: false, reason, message }` (budget spent, run cancelled, run finished). On `allowed: false` return `402` with an OpenAI-style error body whose `message` is the app's message.
  3. Rewrite `model` and `reasoning_effort`, force `stream_options.include_usage = true` when streaming, add `User-Agent: projectnet-agents/1.0` and `x-opencode-session: <runId>`, forward to `https://opencode.ai/inference/go/openai/v1/chat/completions` with `Authorization: Bearer <OPENCODE_GO_API_KEY>`. On 429 or 5xx before any byte of the answer was sent, retry once with each fallback in order.
  4. Stream the answer back unchanged (no buffering of the whole body).
  5. After the stream ends, in `ctx.waitUntil`, `POST {PN_APP_URL}/api/agents/internal/usage` (signed) with `{ runId, role, model, usagePct, tokens: { in, out, cacheRead, cacheWrite }, latencyMs, status }`. `usagePct` is Go's `opencode.allowance` (look for it at the top level of the final JSON or chunk, then under `usage`; it is a share of the pool as a percentage). If a response has no allowance, send `usagePct: null` and the app falls back to its median estimate and marks the request as estimated.
- `POST /events`: body `{ events: AgentEvent[] }` (`lib/agents/events.ts`, at most 50 per call, 256 KB). The Worker verifies the token and forwards the batch signed to `POST {PN_APP_URL}/api/agents/internal/runs/<runId>/events`. Returns 204.
- `GET /health`: `{ ok: true }`.

Bindings and vars: secrets `OPENCODE_GO_API_KEY`, `AGENT_PROXY_SECRET`; vars `PN_APP_URL`, `GO_BASE_URL` (default above).

## Internal app routes (`app/api/agents/internal/*`, signed body, no cookies)

- `POST /authorize`, `POST /usage` as above.
- `POST /runs/[id]/events` with `{ events: AgentEvent[] }`: appends to `agent_events`, updates run status and step count, and on a `done` or `error` event finishes the run.

## Member-apps Worker (`cloudflare/member-apps`)

Serving (no cookies, ever):

- Subdomain mode (`APPS_MODE=subdomain`, `APPS_DOMAIN=pnapps.example`): `https://<slug>.<APPS_DOMAIN>/<path>`.
- Path mode (`APPS_MODE=path`, the free workers.dev option): `https://<worker>.<account>.workers.dev/<slug>/<path>`.
- A request maps to the R2 object `apps/<slug>/<version>/<path>`, where `<version>` is read from `apps/<slug>/live.json`. A path without a file extension that has no object falls back to `index.html` (single page apps). Unknown slug or missing file: a plain 404 page. Response headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: frame-ancestors <PN_APP_URL>`, correct content types, `Cache-Control: public, max-age=60` for HTML and `public, max-age=31536000, immutable` for files under `/assets/`.

Deploy (`Authorization: Bearer <deploy token>`, the token's subject must equal the slug):

- `PUT /_deploy/<slug>/<version>/<path>`: stores one file (2 MB each, 25 MB total, 500 files per version; paths are normalised and may not contain `..`).
- `POST /_deploy/<slug>/<version>/commit`: body `{ files: number }` must match what was uploaded; writes `apps/<slug>/live.json` `{ version, files, bytes, deployedAt }` so the new version goes live at once, then deletes versions other than the new one and the previous one.
- `DELETE /_deploy/<slug>` signed with a signed body (not a token): removes every object of the app, its saved source included (unpublish, account deletion, moderation).

Source (same host rules as `/_deploy`: the apex or workers.dev host only, never an app host; same bearer token rule, the token's subject must equal the slug in the URL):

- `PUT /_source/<slug>`: the body is a `.tar.gz` of the project (without `node_modules`, `dist` and `.git`), at most 5 MB. Stored at R2 key `private/<slug>/source.tgz`. Answers `204`. `400` when the body is not gzip, `413` over 5 MB.
- `GET /_source/<slug>`: answers `200` with `content-type: application/gzip`, or `404` when none is saved.
- An edit's runner reads with `config.source.token` (a token for the source app's slug) and writes with `config.deployToken` (a token for the app it publishes). For an edit these are the same slug; for a remix they differ.

Slugs are `[a-z0-9][a-z0-9-]{2,38}`; `_deploy`, `www`, `api`, `admin` and other reserved words are refused.

## Events (`lib/agents/events.ts`)

The runner posts a stream of `AgentEvent` values; the app stores them in `agent_events` (`seq`, `kind`, `payload`) and the run page folds them with `lib/agents/run-view.ts`.
