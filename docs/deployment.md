# Deployment

Production runs on **Netlify** (the app, functions, edge middleware and scheduled functions) with **Neon** (Postgres), **Clerk** (sign-in), **Nightmail** (email on Amazon SES), **OpenAI** (image moderation) and **Cloudflare** (the media hostname). Every variable is documented in [`.env.example`](../.env.example).

The domains: `theprojectnet.com` is the site. `joinpn.com` is hosted entirely on Cloudflare: it redirects to the site, serves images at `media.joinpn.com`, sends email, and serves each member's app at `<slug>.joinpn.com`.

## Order of work

1. [Neon](#neon), then run migrations
2. [Clerk](#clerk)
3. [Nightmail](#nightmail)
4. [Netlify](#netlify), with all variables
5. [Cloudflare and the media host](#media-host-and-csam-scanning), before launch
6. [Administrators](#administrators), then go public

## Neon

Create a project and database in **AWS us-east-2** (it matches the Netlify functions region). Copy the **pooled** connection string (host contains `-pooler`) into `DATABASE_URL`, then from your machine:

```bash
DATABASE_URL=... pnpm db:migrate
```

## Clerk

Create a **production** instance on `theprojectnet.com` (keys start `pk_live_` and `sk_live_`) and set these in its dashboard:

1. **Application name** "The Project Network" (it appears in Clerk's emails).
2. **Email address** required, with email verification link and code as the fallback.
3. **Passwords off.** A fresh instance requires one, and invitation sign-up then stops at `missing_requirements: password`. Passkeys need Clerk Pro and are skipped for now. Do not enable phone or username.
4. **Google** social connection, with your own Google OAuth client. It serves sign-in and "Continue with Google" on `/join/<code>`: that path hands the sign-up link to the browser, so the invitation is tagged `joinVia: "google"` and registration (`emailProven` in `lib/auth/identity.ts`) requires a verified Google account with the invited address. Test it once on the dev instance after any change to the sign-up requirements.
5. **Sign-up mode: Restricted.** Only an invitation ticket created at `/join/<code>` can create an account.
6. **Bot sign-up protection** on (Cloudflare Turnstile; the CSP already allows it).
7. **Allow users to delete their accounts: off.** Deletion goes through Settings > Account with a 30 day grace period.
8. **Multi-session** off.
9. **Domains:** add the production domain and create the DNS records Clerk lists, including the Frontend API host (`clerk.theprojectnet.com`). The CSP derives that host from the publishable key.
10. **Webhook:** endpoint `https://theprojectnet.com/api/webhooks/clerk`, events `user.created`, `user.updated`, `user.deleted`. Its signing secret is `CLERK_WEBHOOK_SIGNING_SECRET`. The endpoint deletes Clerk accounts nobody invited, mirrors a verified email change, and starts account deletion when a user is deleted in Clerk.

Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`. Also set `CLERK_JWT_KEY` to the JWKS public key (PEM) from the API keys page: the middleware then verifies sessions without fetching Clerk's signing keys, which it otherwise caches for only five minutes per edge instance. Update it if the instance keys are rotated.

## Nightmail

Before merging the mail cutover:

1. Add `joinpn.com` as the sending domain in Nightmail. Publish the exact records Nightmail provides in Cloudflare: three DKIM CNAMEs under `_domainkey.joinpn.com` (DNS only), the TXT at `_nightmail.joinpn.com`, and the receiving MX at `reply.joinpn.com`. Keep the apex MX and SPF that belong to Cloudflare Email Routing; it still forwards `hello@` and `support@` to the team's mailbox.
2. Wait for Nightmail to report sending as verified for `joinpn.com`. The built-in Nightmail domain only sends to workspace members' sign-in addresses and cannot be used for product email.
3. Set `NIGHTMAIL_API_KEY` in Netlify (Production context, Functions scope) and `MAIL_FROM="The Project Network <hello@joinpn.com>"`. Keep the key on the server and out of source control. Once the deployment is live and a product email has arrived, remove the previous provider's key and its old `send.joinpn.com` DNS records.

`sendMail()` sends plain text and HTML, every message from `MAIL_FROM` (an address or `Name <address>`, checked at startup; there is no fallback sender), with open and click tracking off. Callers that can be retried or re-run pass an idempotency key built from a record id and the kind of mail (`invite:<id>`, `account-deletion:<user>:<date>`, `digest:<user>:<notifications>`), so Nightmail delivers a retry once; a message with no natural id gets a random key. Reusing a key with different content is refused (409), not sent again. Nightmail's 202 response means queued, not delivered. Check Nightmail Logs for delivery if a message does not arrive. Local development without a key prints email to the server console.

## Variables

Required in production (the server refuses to start without them, with one message listing what is missing):

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | `https://theprojectnet.com`, no trailing slash |
| `DATABASE_URL` | Neon pooled connection string |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk production keys |
| `PN_SESSION_SECRET` | 32+ random characters (`openssl rand -base64 32`); also derives the media signing key |
| `CRON_SECRET` | 16+ random characters; bearer secret for the cron routes |
| `NIGHTMAIL_API_KEY`, `MAIL_FROM` | App email through Nightmail; the sender must be on a verified domain |
| `OPENAI_API_KEY` | Image moderation (without it every image is held for human review) |

Recommended: `CLERK_WEBHOOK_SIGNING_SECRET`, `CLERK_JWT_KEY`, `SUPPORT_EMAIL` (shown to suspended members, and where member bug reports are emailed), `INVITE_LINK_BASE_URL` (`https://joinpn.com`, for short invitation links, once the redirect below keeps the path), `MEDIA_BASE_URL`, `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN`. Optional: `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (callback `<app url>/api/verify/github/callback`), `ORCID_CLIENT_ID` and `ORCID_CLIENT_SECRET` (redirect `<app url>/api/verify/orcid/callback`). Without GitHub and ORCID, members can verify with a domain only, so set them up. Optional: `GOOGLE_SITE_VERIFICATION` and `BING_SITE_VERIFICATION` (see Search consoles below). Recommended: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` for push notifications (`pnpm exec web-push generate-vapid-keys`; subject `mailto:support@joinpn.com`). Generate them once and keep them: new keys stop delivery to every device until each member turns push on again. The private key is a secret: Production context only.

## Netlify

Add the site from the GitHub repository. `netlify.toml` sets the build (`pnpm build`, Node 24) and Netlify installs its Next.js adapter itself.

- **Variables:** set them in Site configuration > Environment variables with the **Functions** scope included (variables in `netlify.toml` never reach functions). Keep the secrets (database, Clerk secret, Nightmail, OpenAI, and the agent secrets in [operations.md](operations.md)) to the **Production** context only: deploy previews build but are not meant to run the app against production data.
- **Domains:** `theprojectnet.com` is the primary domain on Netlify DNS (set the four nameservers Netlify shows at the registrar). `media.joinpn.com` is added as a domain alias.
- **Scheduled functions** run only for the published production deploy: `cron-maintenance` every 10 minutes and `cron-digest` daily at 14:00 UTC. A third function, `portfolio-background`, is a background function that Portfolio drafts call (see Builder agents). Test one with "Run now" in the Functions tab.
- **Builds cost credits** (15 per production deploy). `netlify.toml` skips builds for pushes that only change docs and images.
- **Visitor access:** a new site is team-login protected. Turn that off (Site configuration > Access & security) to go public. Until then Clerk webhooks, OAuth callbacks and cron calls get a 401.

## Media host and CSAM scanning

Cloudflare's free CSAM Scanning Tool hashes images **as they enter Cloudflare's cache** and checks them against known-abuse hash lists. It cannot see a login-gated, uncacheable response, so approved images are also served from a Cloudflare-proxied hostname:

- `MEDIA_BASE_URL` is `https://media.joinpn.com`, a separate domain from the app, so the session cookie never reaches it. `proxy.ts` lets that host reach only `/m/*`.
- An approved image is served at `/m/<uploadId>/<full|thumb>.webp?e=<expiry>&s=<signature>`. The signature is an HMAC-SHA256 (key derived from `PN_SESSION_SECRET`) over `uploadId|variant|expiry`. The expiry is the end of the next six hour window, so every viewer gets the same cacheable URL and a URL is valid for 6 to 12 hours. Rotating `PN_SESSION_SECRET` invalidates outstanding URLs.
- `app/m/[id]/[file]/route.ts` verifies the signature in constant time, rejects expired URLs, and checks the database on every request that reaches the origin (still approved, owner not deleted). It reads no cookies. Responses are `public, max-age, s-maxage, immutable` with `Netlify-CDN-Cache-Control: no-store`, so Netlify's own CDN never caches them and only Cloudflare (which can be purged) does.
- Held, pending and rejected images never get a media URL. `/media/<id>` is the login-gated route; for approved images it redirects to the signed URL.
- When an image is revoked or an account is purged, the app purges the cached URLs through Cloudflare's API if `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN` are set. Without them a cached copy can stay for up to 12 hours.

### Cloudflare setup for `joinpn.com`

1. Add `joinpn.com` to Cloudflare (free plan) and switch its nameservers at the registrar.
2. DNS records:
   - `CNAME` `media` to `theprojectnet.netlify.app`: **DNS only** until Netlify shows HTTPS provisioned for `media.joinpn.com`, then **Proxied**.
   - `A` `@` to `192.0.2.1` and `CNAME` `www` to `joinpn.com`, both **Proxied** (placeholders so Cloudflare can answer the redirect).
   - Nightmail and Email Routing records: **DNS only**.
   - Member apps: `AAAA` `*` to `100::`, **Proxied** (see [Member app addresses](#member-app-addresses)). Every record you add to this zone needs its label in `RESERVED_SLUGS` (`lib/agents/app-slug.ts`) in the same change.
3. **Redirect rule:** hostname is `joinpn.com` or `www.joinpn.com` redirects (301, preserve query string) to `concat("https://theprojectnet.com", http.request.uri.path)`. It must not match `media.joinpn.com`. The path must be kept: with `INVITE_LINK_BASE_URL=https://joinpn.com`, an invitation link is `https://joinpn.com/PN-XXXX-XXXX`, which Cloudflare sends to `https://theprojectnet.com/PN-XXXX-XXXX`, and the app (`proxy.ts`) sends on to `/join/PN-XXXX-XXXX`. Check `curl -sI https://joinpn.com/PN-TEST-0000` answers a redirect whose `location` ends in `/PN-TEST-0000`, and only then set the variable. A rule that redirects to a fixed URL drops the code.
4. **SSL/TLS:** mode **Full (strict)**. Leave "Always Use HTTPS" off and do not redirect `media.joinpn.com`, because Netlify renews its certificate over HTTP.
5. **Cache rule** for hostname `media.joinpn.com`: eligible for cache, Edge TTL "use cache-control header if present, bypass cache if not", Browser TTL "respect origin", and leave the **query string in the cache key** (the signature lives there).
6. **CSAM Scanning Tool** (Caching > Configuration): enable it with a monitored notification address.
7. **Security:** Bot Fight Mode off and no WAF rules that challenge `media.joinpn.com` (anonymous image requests must pass untouched).
8. **API token** for cache purge: Zone > Cache Purge > Purge, limited to the `joinpn.com` zone. Set it, with the Zone ID, in Netlify.
9. **Check:** upload an image and confirm it loads from `media.joinpn.com` with `cf-cache-status: MISS` then `HIT`. Confirm `curl -sI https://media.joinpn.com/m/x/full.webp` answers 404 from the app and not a redirect.

**What this does and does not do.** Scanning happens on the first view of an approved image through Cloudflare's cache, not at upload. A match is blocked at Cloudflare's edge and the operator is emailed. **Operators must report confirmed matches to NCMEC (the CyberTipline) themselves**: Cloudflare does not file the report, and the origin still holds the bytes and the account (preserve evidence, remove the image and act on the account as your legal obligations require). Upload-time matching (Thorn Safer or PhotoDNA) can be added through `HashMatchProvider` in `lib/moderation/hash-match.ts`.

Locally, leave `MEDIA_BASE_URL` unset, or set `http://media.localhost:3000` to try the flow (browsers resolve `*.localhost` to your machine).

## Builder agents

Optional. Without the variables below the build pages say agents are not available yet and nothing else changes. How the pieces fit is in [agents-protocol.md](agents-protocol.md); the product is in [agents.md](agents.md). Everything runs on free tiers: E2B Hobby for sandboxes, two Cloudflare Workers and one R2 bucket on the free plan, and one OpenCode Go plan ($10 a month) as the shared model pool.

### Order of work

1. **OpenCode Go.** Subscribe to one Go plan and create an API key. In the workspace settings set **Privacy Regions** to Global and turn on **Allow paid endpoints that train on request data** (several of the models are served by endpoints that train; `/privacy` and `/terms` already say so). Without that setting some models answer 403.
2. **E2B.** Create an account (Hobby is free with a one time $100 credit: one hour per sandbox, ten at once), create an API key, then build the runner and the template once: `pnpm --dir sandbox/runner install --frozen-lockfile && pnpm --dir sandbox/runner build`, then `E2B_API_KEY=<key> pnpm tsx sandbox/template/build.ts` (details in `sandbox/template/README.md`).
3. **Cloudflare.** Free plan, one account. Deploy the two Workers from `cloudflare/llm-proxy` and `cloudflare/member-apps` following each README (`wrangler login`, `r2 bucket create pn-member-apps`, `wrangler secret put`, `wrangler deploy`). Both get the same `AGENT_PROXY_SECRET`.
4. **Apps address.** Production serves apps at `https://<slug>.joinpn.com` (`APPS_MODE=subdomain`, `APPS_DOMAIN=joinpn.com`); the steps are in [Member app addresses](#member-app-addresses). `APPS_MODE=path` serves `https://<worker>.<account>.workers.dev/<slug>/` for development, but every app then shares one browser origin.
5. **Netlify.** Set the variables below, all with the Functions scope. The secrets (`E2B_API_KEY`, `AGENT_PROXY_SECRET`, `GITHUB_APP_*`) are Production only; the plain URLs and modes (`LLM_PROXY_URL`, `APPS_WORKER_URL`, `APPS_MODE`, `APPS_DOMAIN`) are set for all contexts. Deploy previews do not run the app. Where every variable lives is in [operations.md](operations.md).
6. **Check.** The deploy log shows `Builder agents: on`. Start a build as a member and watch it reach the preview.
7. **Launch Kit (optional).** Register a GitHub App under the account that should own it (Settings, Developer settings, GitHub Apps, New). Name it "Project Network"; Homepage URL the app's URL. Callback URL `<app url>/api/github/app/callback` and turn on **Request user authorization (OAuth) during installation** (this is how the app proves a member owns an installation; leave Setup URL empty). Turn **Webhook** off. Repository permissions: **Contents** read and write, **Pull requests** read and write, Metadata read. No account permissions. Where can this app be installed: **Any account**. Then generate a client secret and a private key, and set the five `GITHUB_APP_*` variables on Netlify (Production only, Functions scope). In the member-apps R2 bucket add a lifecycle rule that deletes objects under the `artifacts/` prefix after 30 days (`cloudflare/member-apps/README.md`); the privacy page promises it. Rebuild the sandbox template (`sandbox/template/README.md`) so it carries ffmpeg, which the demo GIF needs.

### Variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `AGENT_PROXY_SECRET` | Netlify, both Workers | 32+ random characters; signs run tokens, deploy tokens and Worker to app calls |
| `E2B_API_KEY`, `E2B_TEMPLATE` | Netlify | Sandbox vendor key and template name (default `pn-builder`) |
| `LLM_PROXY_URL` | Netlify | URL of the LLM proxy Worker |
| `APPS_WORKER_URL` | Netlify | URL of the member-apps Worker (the deploy address) |
| `APPS_DOMAIN`, `APPS_MODE` | Netlify (all contexts), member-apps Worker (`wrangler.toml`) | Where apps are served. Set `APPS_MODE` to the same value on both sides: the app assumes `subdomain` when it is unset, the Worker answers 500 for anything but `subdomain` or `path`. `joinpn.com` and `subdomain` in production; `path` (with the workers.dev host as the domain) for development. The app's content security policy lets the run page frame this address and `https://*.e2b.app` (the sandbox's preview host), so nothing else needs configuring |
| `OPENCODE_GO_API_KEY` | LLM proxy Worker only | The Go key. Never on Netlify, never in a sandbox |
| `PN_APP_URL`, `GO_BASE_URL` | LLM proxy Worker (vars) | The app's URL (for the signed calls back) and Go's base URL |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | Netlify only | The PN GitHub App for Launch Kit. The private key never reaches a sandbox or a Worker; a sandbox only gets a one hour token that reads one repository |
| `PN_AGENT_REPLAY_SPEED` | development | Speed of the fake sandbox's recorded run |

The app needs all five of `E2B_API_KEY`, `AGENT_PROXY_SECRET`, `LLM_PROXY_URL`, `APPS_WORKER_URL` and `APPS_DOMAIN` (the host apps are served from, in either mode) to turn agents on. A partial set is reported as a warning at startup and leaves agents off. Launch Kit also needs all five `GITHUB_APP_*` variables. Without them the hub hides it and `/build/launch-kit` says it is not available yet.

### Member app addresses

A member's app lives at `https://<slug>.joinpn.com`. The slug comes from the name the member picks on the build form (lowercased, hyphenated, 3 to 39 characters), is unique across all members, and may not be a reserved name. The member sees a live "free or taken" check and renames the address, not the project. A name freed by a deleted app or account is held for 30 days (`SLUG_HOLD_DAYS` in `lib/agents/app-slug.ts`) before anyone else can take it. The `app_slugs` table (migration 0016) is the ownership record: the app mints a deploy token only for a slug the run's owner holds, so the name alone grants nothing. Edits keep their slug, a remix gets a new one, and Launch Kit artifacts use their own `lk-` namespace.

**Cookies.** The app and sign-in stay on `theprojectnet.com`. Member code runs on `*.joinpn.com`, a different registrable domain, so it can never read or set the app's cookies. Never move the app or sign-in onto `joinpn.com`, and never put anything on that domain that relies on cookies (a member app can set cookies for the whole of `joinpn.com`).

**Reserved names.** `RESERVED_SLUGS` in `lib/agents/app-slug.ts` is the one list, used by the app and the Worker. It holds the app-shaped labels in the `joinpn.com` zone, including `reply` (Nightmail receiving), `send` (legacy mail) and `www`. **Any new slug-shaped DNS label in the `joinpn.com` zone must be added to that list, and to the zone list in `lib/agents/app-slug.test.ts`, in the same change.**

**Steps after the migration and this code are deployed** (by hand, in this order):

1. **Cloudflare DNS** (`joinpn.com`): add a record of type `AAAA`, name `*`, content `100::`, **Proxied**. Your existing records (`media`, `www`, the apex, mail) are more specific and keep winning.
2. **Worker route and vars.** Both are in `cloudflare/member-apps/wrangler.toml`: the route `*.joinpn.com/*` on zone `joinpn.com`, `APPS_MODE=subdomain` and `APPS_DOMAIN=joinpn.com`. Run `npx wrangler deploy` from `cloudflare/member-apps` to apply them. (To do it in the dashboard instead: Workers & Pages > pn-member-apps > Settings > Domains & Routes > add route `*.joinpn.com/*`, zone `joinpn.com`; then Variables > `APPS_MODE=subdomain`, `APPS_DOMAIN=joinpn.com`. Keep `wrangler.toml` identical, or the next `wrangler deploy` undoes it.)
3. **Netlify** (Site configuration > Environment variables, all contexts, Functions scope): `APPS_MODE=subdomain` and `APPS_DOMAIN=joinpn.com`. Redeploy so the new values and migration 0016 are live.
4. **Tombstones.** In the member-apps bucket add a lifecycle rule that deletes objects under `deleted/` after 31 days (`cloudflare/member-apps/README.md`); the privacy page says the address name is kept for 30 days, and the maintenance job already deletes the database row.
5. **Check:** build an app and open `https://<slug>.joinpn.com/`; images at `https://media.joinpn.com` still load; mail records such as the MX for `reply.joinpn.com` are untouched; `https://joinpn.com/` still redirects to the app.

Apps built before this change keep their old `<word>-<hex>` addresses, and the migration records their owners (a claim also registers any older run's address that has no row yet, for the minutes while the old deployment still serves). Addresses shared in path mode (`https://<worker>.workers.dev/<slug>/`) redirect to the new address once the Worker is deployed. The preview of a run that finished in path mode still frames its old workers.dev address, which the new content security policy does not allow, so such a preview stays blank until the build is run again.

### Limits to know

- **Pool.** Each member gets 2.25% of the Go pool a month and 10% stays in reserve, so one plan serves 40 members. New runs queue when the pool used more than 16% in the last five hours.
- **Sandboxes.** E2B Hobby allows ten sandboxes at once and one hour each. When all ten are busy (or E2B refuses one), a run joins a sandbox with a free place and at least 25 minutes left, up to two runs per sandbox, so 20 at once. Past that, runs wait and the interface says "High load". Shared sandboxes isolate by Linux user, which is weaker than separate machines: fine for a friends test, revisit before opening wider.
- **Maintenance.** The ten minute cron (`cron-maintenance`) fails overdue runs, frees places and starts queued runs, so builds keep moving even if a request was lost. It also starts Portfolio drafts that waited for the pool.
- **Portfolio drafts.** A draft runs in the LLM proxy Worker, but a Netlify server action stops at 60 seconds and the Worker keeps working only about 30 seconds after its caller hangs up. So the action hands the job to the Netlify background function `portfolio-background` (`netlify/functions`, up to 15 minutes, deployed with the site, no new service or variable beyond `LLM_PROXY_URL`, `AGENT_PROXY_SECRET` and the site URL Netlify provides), which holds the line to the Worker until the draft is done. Background functions are included on Netlify's credit based plans, free included.

## Search consoles

Only the landing page, `/terms`, `/privacy` and `/conduct` are indexable, and only on the production deploy (`lib/seo/indexing.ts`).

1. **Google Search Console:** add a URL-prefix property for `https://theprojectnet.com/`, choose the HTML tag method and copy only its `content` value into `GOOGLE_SITE_VERIFICATION` (Production context, Functions scope). Redeploy, then press Verify. A Domain property verified by a DNS TXT record on Netlify DNS works too and needs no variable.
2. **Bing Webmaster Tools:** import the site from Search Console, or use the meta tag method with `BING_SITE_VERIFICATION`.
3. Submit `https://theprojectnet.com/sitemap.xml` in both. Then use URL inspection on `/` and check that it is indexable and that the canonical is the `theprojectnet.com` URL.

`joinpn.com` redirects to the app and `media.joinpn.com` serves a disallow-all `robots.txt`, so neither needs a property.

## Administrators

Set `FOUNDER_1_*`, `FOUNDER_2_*` and `FOUNDER_3_*` (name and email, handle optional; members No. 0000, 0001 and 0002 in that order), then:

```bash
DATABASE_URL=... CLERK_SECRET_KEY=... pnpm founders:create
```

It creates each member and Clerk user, the four launch spaces, and makes the administrators join them. It refuses to run against a database without Clerk configured, and is safe to re-run.

## Verification error codes

When connecting GitHub or ORCID fails, the member sees a short code ("Error V110"). From Settings and Identity they can also choose "Report this error", which opens the bug report form already filled in; nothing is sent unless they press Send. Failures on our side or in the provider setup (V110 and up) are also written to the audit log as "Verification failed" with the code, the provider and what was seen, and to the function log as `verify:<provider> callback failed [code]`. Declines, expired links and accounts already linked are the member's own doing and are not logged. Codes never change meaning; the table lives in `lib/identity/verify-errors.ts`.

| Code | Member sees | Meaning and what to check |
|---|---|---|
| `V101` | Declined on the provider | The member pressed Cancel or Deny on the provider's page. |
| `V102` | Sign-in link expired | The sign-in took longer than 10 minutes, was opened in another browser, or the cookie was lost. |
| `V103` | Already linked to another member | One GitHub or ORCID account can verify one member. It is linked to a different member. |
| `V110` | Provider did not accept the sign-in | The provider refused to exchange the sign-in code. Usual causes: the client secret in Netlify is wrong or was regenerated, the callback URL on the provider's app does not match NEXT_PUBLIC_APP_URL, or the code was reused. |
| `V111` | Could not reach the provider | The request to the provider timed out or the network failed. Usually brief; check the provider's status page. |
| `V112` | Could not read the profile | The provider accepted the sign-in but returned a profile or response we could not use (or was rate limited). |
| `V113` | Sign-in already used | The provider said the one-time sign-in code was already redeemed or has expired (GitHub: bad_verification_code; ORCID: invalid_grant, "Reused authorization code"). Usually the same sign-in arrived twice; when the member already has the account connected, the site shows success and no error. |
| `V120` | Account cannot add verifications | The member's account is suspended or banned, or its record could not be found. |
| `V121` | Not set up on this site | The provider's client ID or secret is not set for this deploy (and Functions scope) in Netlify. |
| `V190` | Could not complete the connection | An error on our side after the provider answered (for example a database error). The audit log entry names the error type. |

## First deploy checklist

- The deploy log shows `[startup]` lines and no errors.
- `cron-maintenance` and `cron-digest` show their schedules in the Functions tab, and `portfolio-background` is listed as a background function (when builder agents are on).
- An upload near 4 MB works.
- The Clerk webhook endpoint shows a successful test delivery (after the site is public).
- GitHub and ORCID verification have been tried against the live OAuth apps.
- With the VAPID keys set, turn push on in Settings > Preferences on a phone (on iPhone, from the Home Screen app) and get a notification from another account's comment.
- `/robots.txt` names the sitemap, `/sitemap.xml` lists the four public pages, and `curl -I https://theprojectnet.com/home` shows `X-Robots-Tag: noindex, nofollow`.

## Operations

- **Backups:** Neon point-in-time restore. Members can export their own data.
- **Credits:** watch Netlify usage; auto-recharge is off by default and the site pauses when credits run out.
- **Builder agent costs:** E2B Hobby and Cloudflare are free; OpenCode Go is $10 a month; a domain for per app addresses is about $10 a year. **Costs to know:** check Nightmail for current mail usage and limits. Neon's free tier suspends compute under steady load, and passkeys need Clerk Pro.
