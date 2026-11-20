# LLM proxy Worker

Sits between the build sandbox and OpenCode Go. The sandbox holds a short-lived run token, never the Go key. The Worker asks the app whether the run may spend, forwards the call to Go, streams the answer back, and reports usage and run events to the app. The contract is [docs/agents-protocol.md](../../docs/agents-protocol.md); the code is `src/index.ts`.

| Route | What it does |
| --- | --- |
| `POST /v1/chat/completions` | OpenAI-compatible. `model` is a role (`plan`, `build`, `read`, `write`, `write_formal`, `rescue`). Body limit 4 MB. |
| `POST /portfolio` | A Portfolio job (see agents-protocol.md). Body limit 256 KB. Streams newlines while the job runs, then ends; progress and the draft reach the app as events. |
| `POST /events` | A batch of up to 50 run events, 256 KB at most, with an optional `batchId` the runner reuses when it resends, forwarded signed to the app. Answers 204. |
| `GET /health` | `{ "ok": true }`, 200, no auth. The POST routes answer 401 without a valid run token, and 500 when the Worker has no secrets yet. |

There is no CORS: the caller is a server, so browsers are never allowed to call it. Errors use the OpenAI shape, `{ "error": { "message", "type", "param", "code" } }`.

## Settings

| Name | Kind | Value |
| --- | --- | --- |
| `OPENCODE_GO_API_KEY` | secret | The OpenCode Go key. |
| `AGENT_PROXY_SECRET` | secret | The same value the app has. Generate it once (`openssl rand -base64 32`); 32 or more characters. |
| `PN_APP_URL` | var | Origin of the app. Set in `wrangler.toml`. |
| `GO_BASE_URL` | var | Base of Go's OpenAI API. Set in `wrangler.toml`; the Worker appends `/chat/completions`. |

## Deploy

Run these from this directory. You need a free Cloudflare account and a login.

```bash
npx wrangler login
npx wrangler deploy
npx wrangler secret put AGENT_PROXY_SECRET
npx wrangler secret put OPENCODE_GO_API_KEY
```

`wrangler deploy` prints the Worker address, for example `https://pn-llm-proxy.<account>.workers.dev`. Put that address in the app as `LLM_PROXY_URL`; its host joins the sandbox egress allowlist on its own (`lib/agents/sandbox/egress.ts`). Check it with:

```bash
curl https://pn-llm-proxy.<account>.workers.dev/health
```

Watch live requests with `npx wrangler tail`.

## Develop

`pnpm vitest run cloudflare/llm-proxy --pool=forks --maxWorkers=1` runs the tests from the repository root. `npx wrangler deploy --dry-run --outdir /tmp/out` builds the bundle without uploading it.
