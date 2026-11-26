# Operations

Facts and rules for anyone, human or agent, who touches infrastructure, environment variables, secrets or a product rule. Names only: **never write, commit or log a secret value.**

**Rule: whoever changes infrastructure, an environment variable or a product rule updates this file in the same pull request.** Keep `.env.example` in sync with the variable table below.

Last verified: 2026-11-20 (against `main` after the builder agents stack, PR #36 to #43). Items marked *(brief)* come from Arav and cannot be checked from the repository.

## Live infrastructure

| Piece | Fact |
| --- | --- |
| App | Netlify team "Clownhouse", project "theprojectnet". Serves https://theprojectnet.com; joinpn.com redirects there. Auto-deploys `main` and runs `pnpm db:migrate` first (`netlify.toml`). Each production deploy costs Netlify credits (15), so avoid pointless pushes to `main`; docs-only pushes are skipped. *(brief for the names)* |
| Domains | `theprojectnet.com` (NS1 DNS, Netlify) is the app and sign-in. `joinpn.com` (Cloudflare DNS) holds the redirect, `media.joinpn.com`, mail records and, from PR #45, member apps at `<slug>.joinpn.com`. The two are different registrable domains so member code can never touch the app's cookies: never move the app or sign-in onto `joinpn.com`. A new DNS record in the `joinpn.com` zone must be added to `RESERVED_SLUGS` (`lib/agents/app-slug.ts`) in the same change. |
| LLM proxy Worker | https://pn-llm-proxy.pn-llm-proxy.workers.dev (Cloudflare workers.dev subdomain `pn-llm-proxy`). Holds the OpenCode Go key, which never goes on Netlify or into a sandbox. `GET /health` answers 200; the POST routes answer 401 without a valid run token (500 first if the Worker has no secrets). *(brief for the URL)* Usage reports the app cannot take wait in the KV namespace `USAGE_OUTBOX` and a five-minute cron trigger delivers them (`cloudflare/llm-proxy/README.md`): **creating that namespace and uncommenting its binding in `wrangler.toml` is a manual step**; without it a report that fails twice is lost. |
| Member-apps Worker | https://pn-member-apps.pn-llm-proxy.workers.dev (the deploy address, `APPS_WORKER_URL`). Path mode until PR #45's steps are done, then `<slug>.joinpn.com`. Uses the R2 bucket `pn-member-apps`. The R2 lifecycle rule that deletes `artifacts/` after 30 days (the privacy page promises it) is a **manual Cloudflare dashboard step**, or the command in `cloudflare/member-apps/README.md`; no code enforces it. The lifecycle rule `expire-tombstones` on `deleted/` (31 days, one day past the 30 days an address is held) clears tombstones, and is **also a manual step** (`cloudflare/member-apps/README.md`). |
| E2B | Template `pn-builder`, id `ij2duauhadbj71505gkx`, built 2026-11-19 with ffmpeg *(brief)*. Hobby plan: 1 hour per sandbox, 10 concurrent. Overflow runs at most 2 tenants per sandbox, and a tenant joins only with 25 minutes or more left (`lib/agents/limits.ts`). Rebuild with `pnpm --dir sandbox/runner install --frozen-lockfile && pnpm --dir sandbox/runner build`, then `E2B_API_KEY=... pnpm tsx sandbox/template/build.ts`, whenever `sandbox/template` or the runner bundle changes. **The template must be rebuilt to pick up the Node 24 pin:** the base image's older Node sat first in the tenant `PATH`, so the runner and members' builds ran on Node 20; the build now removes it and fails unless `node -v` is v24 under the tenant `PATH` and the default user, and pins the global pnpm to the repo's version (`sandbox/template/README.md`). After a rebuild, check with `env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin node -v` in a sandbox (v24). **The template must be rebuilt for the runner isolation change (it installs `sudo`, and the runner now expects a worker user).** Each run is two Linux users: the runner's (the controller, which holds the credentials) and a worker that runs project code; a second tenant joins a sandbox only when the first one's cgroup limits were verified in effect, so on a template whose cgroup controllers cannot be delegated, overflow runs queue instead of sharing. Daytona is a planned fallback, but **no adapter exists in the code** (providers are `e2b` and `fake`). |
| GitHub App (Launch Kit) | "Project Network", App ID 5844087, slug `project-network`, owned by the `aravhawk` user account *(brief)*. Callback `https://theprojectnet.com/api/github/app/callback`, OAuth during install on, webhook off, Contents and Pull requests read and write, installable by any account. Separate from the `GITHUB_CLIENT_ID` OAuth app that verifies sign-in (`/api/verify/github/callback`). |
| Mail | App email goes through `sendMail()` in `lib/mail.ts` to Nightmail (Amazon SES), or to the local server console without a key. Clerk handles sign-in mail separately. Keep the remote branch `temporary-do-not-delete-ses`. |
| Storage | `lib/storage.ts` is an adapter: Netlify Blobs in production (stores `uploads`, `uploads-preview`, `uploads-dev`) and local disk otherwise, chosen automatically. Arav is writing the R2 adapter himself: agents must not write it. |
| CI and review | GitHub Actions (`.github/workflows/ci.yml`: lint, typecheck, four test shards). There is no PR review bot: authors review their own changes locally (for example with Claude), and no one adds review bots or apps (decided 2026-11-23, for the noise and the Actions minutes). Work goes in stacked PRs and only Arav merges. |

## Where each variable and secret lives

Placement marked *(brief)* is what Arav set; the rest is from `docs/deployment.md`. Variables the app reads must have the **Functions** scope in Netlify, and secrets are Production-only.

| Name | Read by | Lives in |
| --- | --- | --- |
| `E2B_API_KEY` | app | Netlify, Production, Functions, secret *(brief)* |
| `AGENT_PROXY_SECRET` | app, both Workers | Netlify, Production, Functions, secret *(brief)*; Worker secret on `llm-proxy` and `member-apps`. One value, 32+ characters |
| `OPENCODE_GO_API_KEY` | llm-proxy Worker | Worker secret only. Never Netlify, never a sandbox |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID` | app | Netlify, Production, Functions *(brief)* |
| `GITHUB_APP_CLIENT_SECRET` | app | Netlify, Production, Functions, secret *(brief)* |
| `GITHUB_APP_PRIVATE_KEY` | app | Netlify, Production, Functions, secret; set by Arav. May be pasted with `\n` escapes, with stray whitespace, or flattened onto one line with spaces: `normalizePrivateKey` in `lib/github/app.ts` rebuilds a proper PEM. Never reaches a sandbox or a Worker |
| `LLM_PROXY_URL`, `APPS_WORKER_URL`, `APPS_MODE`, `APPS_DOMAIN` | app (`APPS_MODE` and `APPS_DOMAIN` also the member-apps Worker) | Netlify, all contexts *(brief)*. Worker side: vars in `cloudflare/member-apps/wrangler.toml` |
| `PN_APP_URL`, `GO_BASE_URL` | llm-proxy Worker (`PN_APP_URL` also member-apps) | Worker vars in `wrangler.toml` |
| `E2B_TEMPLATE` | app, template build | optional, default `pn-builder` |
| `NEXT_PUBLIC_APP_URL`, `DATABASE_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `PN_SESSION_SECRET`, `CRON_SECRET`, `NIGHTMAIL_API_KEY`, `MAIL_FROM`, `OPENAI_API_KEY` | app | Required in production (the server refuses to start without them). Netlify, Production, Functions; the secrets are `DATABASE_URL`, `CLERK_SECRET_KEY`, `PN_SESSION_SECRET`, `CRON_SECRET`, `NIGHTMAIL_API_KEY`, `OPENAI_API_KEY` |
| `CLERK_WEBHOOK_SIGNING_SECRET`, `CLERK_JWT_KEY`, `SUPPORT_EMAIL`, `INVITE_LINK_BASE_URL`, `MEDIA_BASE_URL`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` | app | Recommended. Netlify. The token and webhook secret are secrets |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `ORCID_CLIENT_ID`, `ORCID_CLIENT_SECRET`, `ORCID_BASE_URL` | app | Optional (sign-in verification). Netlify; the secrets are the two `*_CLIENT_SECRET` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | app | Optional, all three or push is off. Keep the same keys forever. Private key: Production only |
| `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION` | app | Optional, production deploy only |
| `FOUNDER_{1,2,3}_{EMAIL,NAME,HANDLE}` | `pnpm founders:create` | Your shell, once |
| `PN_PRODUCTION`, `PN_ALLOW_DEV_AUTH`, `PN_SKIP_MIGRATE`, `DATABASE_POOL_MAX`, `PGLITE_DIR`, `SHARP_CONCURRENCY`, `PN_AGENT_REPLAY_SPEED` | app, scripts | Optional tuning and development knobs; see `.env.example` |

- **Agents turn on only when all five** of `E2B_API_KEY`, `AGENT_PROXY_SECRET`, `LLM_PROXY_URL`, `APPS_WORKER_URL` and `APPS_DOMAIN` are set **and valid** (`lib/agents/env.ts`, `checkAgentEnv`): `AGENT_PROXY_SECRET` at least 32 characters and, in production, not the development placeholder, and `LLM_PROXY_URL` and `APPS_WORKER_URL` https URLs. An invalid configuration turns agents off, not on. **Launch Kit also needs all five `GITHUB_APP_*`.** Without them, development runs a fake sandbox and production hides the pages.
- Set `APPS_MODE` the same on Netlify and the Worker. The app treats an unset value as `subdomain`; the Worker answers 500 unless it is exactly `subdomain` or `path`.
- Never commit or log a value. New variables go in `.env.example`, `docs/deployment.md` and the table above.
- **Before merging the Nightmail cutover**, publish the DKIM CNAMEs, `_nightmail.joinpn.com` TXT and `reply.joinpn.com` MX in Cloudflare, verify sending for `joinpn.com` in Nightmail, and set `NIGHTMAIL_API_KEY` in Netlify Production (Functions). After confirming the production send, remove the previous provider's key and its old `send.joinpn.com` DNS records. Keep Cloudflare Email Routing for the apex. See [deployment](deployment.md#nightmail).

## Product rules agents must respect

- **Invite-only, real names.** Each member has 10 single-use invitations for life; founders and outreach members are uncapped. An invitation goes by email (bound to one address, expires in 14 days, and the network sends the mail) or as an open link (expires in 7 days, nothing is sent). Accounts verify through GitHub, ORCID or a domain; it is optional and earns a checkmark. Full list of product decisions: `AGENTS.md`.
- **Builder agents (greenlit 2026-11-18):** Ship It, Remix, Build Weekends, Launch Kit and Portfolio. The earlier Ship Log, Scout, Ask Router and Reviewer ideas were **not** greenlit: do not build them.
- **Usage.** One shared OpenCode Go pool. A member's month is 2.25% of the pool, with a 10% reserve (it funds Build Weekend rewards) and a 16% guard over the last 5 hours. The reserve is enforced: base grants for a month stop at 90% of the pool (`POOL_BASE_LIMIT_PCT`), so the 41st member to spend in a month gets what is left, possibly nothing, and is told the month's usage is given out (an interim safeguard from the review of 2026-11-23: Arav will decide the pool policy, the alternative being an invitation cap, before the network reaches about 35 active members, so leave it as it is until then). Members see only the percent they have left, a per-run estimate, and lifetime tokens on their profile (hideable). The framing is an off-peak discount. Never show dollars or model names.
- **Member app addresses are held 30 days, then claimable again.** A deleted app's or erased account's address keeps its `app_slugs` row (no owner, no run) and the Worker's tombstone for `SLUG_HOLD_DAYS` (30 days); the maintenance job then deletes the row. The browser origin of an app is its address, so the next app on a reused name can see what earlier visitors saved there: Arav accepted that risk in the review of 2026-11-23 (ask before changing it). The privacy page says 30 days.
- **Model routing** (`lib/agents/models.ts`, config only, nothing else names a provider): plan on GLM-5.3 high; build and write on DeepSeek V4.1 Flash high; read on Muse 1.3 Contributor xhigh; write_formal and rescue on GLM-5.3 high.
- **Test phase.** Members' agents run on OpenCode Go for a small group of friends. That is a known terms-of-service risk Arav accepted, with a move off Go planned. The team itself codes the network with Claude Sonnet 5.5 high, never Go.

## Not decided

Do not treat these as rules or build for them: the Pro price and payment provider, the Build Weekend Saturday-hold plan, the final hosting move (Netlify, Cloudflare Workers Paid or others), and DMs before intros.
