# The Project Network

A private, invitation-only network where verified, real-name members share projects and research. Each member can invite at most ten people, ever.

- Product and engineering spec: [`docs/SPEC.md`](docs/SPEC.md)
- Code conventions, slice ownership and the design language: [`docs/BUILD.md`](docs/BUILD.md)
- Environment variables and Clerk dashboard setup: [`.env.example`](.env.example)

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind v4 with shadcn/Radix primitives, Drizzle ORM on Postgres (Neon in production, in-process PGlite locally), Clerk for passwordless auth (email links and Google; passkeys when the Clerk plan allows), OpenAI moderation for images, Netlify Blobs for media (served through a Cloudflare-proxied media hostname so Cloudflare's CSAM Scanning Tool can scan it), Resend for email, Netlify scheduled functions for digests and maintenance. Hosted on Netlify (Next.js through Netlify's OpenNext adapter).

## Local development

No external services are needed locally. Without `DATABASE_URL` the app uses PGlite under `.data/pglite` (migrations apply automatically). Without Clerk keys it uses a development sign-in that is disabled in production (never on a Netlify deploy, never with Clerk configured, never with a real `DATABASE_URL` in a production build).

```bash
pnpm install
pnpm seed:dev        # founders, ten members in an invite tree, sample entries
pnpm dev             # http://localhost:3000, sign in at /sign-in
pnpm test            # Vitest (in-memory PGlite)
pnpm build
```

The seed prints usable invite codes so you can walk through `/join/<code>`, onboarding and verification. `pnpm seed:dev` refuses to run when `DATABASE_URL` is set. Only one process may open a PGlite directory at a time: stop `pnpm dev` before running a script against the same `.data/pglite`.

To try real Clerk locally, `npx -y clerk@latest init --accountless --framework next --pm pnpm --no-skills -y` in a scratch directory gives temporary development keys with no account. Put the two keys in `.env.local` and open `/sign-in`. Email addresses containing `+clerk_test` accept the code `424242`. See the end of [`.env.example`](.env.example) for the Clerk dashboard settings the invitation flow depends on.

## Security model in one page

- **Content Security Policy** is built per request in `proxy.ts` (`lib/security/csp.ts`): a nonce plus `strict-dynamic` for scripts, `frame-ancestors 'none'`, `object-src 'none'`, `form-action 'self'`, images only from the app and the media host (when configured), Clerk's Frontend API (derived from the publishable key), `img.clerk.com` and Cloudflare Turnstile. Every page renders per request because a nonce needs it. `style-src` keeps `'unsafe-inline'` because Clerk, shiki and KaTeX emit inline styles.
- **Access** is decided by our `users` row on every request, not by the session alone: suspended, banned, deleted members and members who asked to delete their account lose access on the next request.
- **Startup validation**: in production runtime the server refuses to start with one message listing missing or unsafe configuration (`instrumentation.ts`, `lib/startup.ts`). It never runs during `next build`.
- **Account data**: Settings > Account has "Download your data" (`/api/account/export`, JSON, five a day) and "Delete account" (confirm by typing the handle). Deletion starts a 30 day grace period, signs the member out, and can be cancelled by signing in again. After 30 days the maintenance cron removes the member's content, uploads and Clerk user and turns the member record into a tombstone ("Former member") so the invite lineage stays intact.
- **Clerk webhook** `/api/webhooks/clerk` (signature verified): deletes Clerk accounts that nobody invited, mirrors a verified email change, and starts account deletion when a Clerk user is deleted.

## Production setup

1. **Neon.** Create a project and database. Copy the pooled connection string (host contains `-pooler`) into `DATABASE_URL`, then run `pnpm db:migrate` once from your machine with `DATABASE_URL` exported.
2. **Clerk.** Create a production instance and follow the dashboard checklist at the end of [`.env.example`](.env.example): Restricted sign-up mode, passkeys and email links and Google, **passwords off**, self-deletion off, bot protection on, the production domain, and the webhook endpoint `https://<your-domain>/api/webhooks/clerk` with events `user.created`, `user.updated`, `user.deleted`. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and (after the endpoint exists) `CLERK_WEBHOOK_SIGNING_SECRET`.
3. **Founders.** Set `FOUNDER_1_*`, `FOUNDER_2_*` and `FOUNDER_3_*` (members No. 0000, 0001 and 0002, in that order), then run `pnpm founders:create` with `DATABASE_URL` and `CLERK_SECRET_KEY` exported. It creates the member record and the Clerk user for each founder and the four launch spaces. It refuses to run against a database without Clerk configured.
4. **Uploads (Netlify Blobs).** Nothing to set up: the site's functions get Netlify Blobs automatically, and `lib/storage.ts` writes to the `uploads` store (deploy previews use `uploads-preview`, `netlify dev` uses `uploads-dev`), with strong consistency so a deleted or revoked image is gone at once. Netlify Blobs has no public URLs: every byte is read server side and streamed either through `/media` (login required) or, for approved images, through the media host below. Browse the stores in the Netlify UI under Blobs.
5. **Resend.** Add and verify `joinpn.com` as the sending domain (SPF and DKIM records go in the Cloudflare zone, DNS only), then set `RESEND_API_KEY`; `MAIL_FROM` is `The Project Network <hello@joinpn.com>`. Clerk's own records go on `theprojectnet.com`.
6. **Secrets.** `OPENAI_API_KEY` (image moderation), `PN_SESSION_SECRET` (`openssl rand -base64 32`), `CRON_SECRET` (random, 16+ characters), `NEXT_PUBLIC_APP_URL` (`https://...`, no trailing slash), optionally `SUPPORT_EMAIL`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` (callback `<app url>/api/verify/github/callback`) and `ORCID_CLIENT_ID`/`ORCID_CLIENT_SECRET` (redirect `<app url>/api/verify/orcid/callback`). Without GitHub and ORCID, members verify with a domain only.
7. **Netlify.** Add a new site from the GitHub repository (Netlify reads `netlify.toml`: `pnpm build`, Node 24, and the Next.js adapter, which it installs itself). Set every variable above in Site configuration > Environment variables with the **Functions** scope included (variables in `netlify.toml` never reach functions), for the Production context. Deploy previews need a database (ideally a Neon branch), Clerk keys and secrets too; vendor keys may be missing there. Domain management: `theprojectnet.com` is the primary domain (DNS on Netlify DNS: set the four nameservers Netlify shows for `theprojectnet.com` at the registrar), with `media.joinpn.com` as an alias (see the media section). `joinpn.com` itself lives on Cloudflare and only redirects. Two scheduled functions trigger the jobs: `netlify/functions/cron-maintenance.mts` every 10 minutes and `netlify/functions/cron-digest.mts` daily at 14:00 UTC; each calls its `/api/cron/*` route on the site's main URL with `Authorization: Bearer $CRON_SECRET`. They run only for the published production deploy (use "Run now" in the Functions tab to test one). Collaborators on the GitHub repository can push and get deploy previews; team members on the Netlify Pro plan are free.
8. **Media host and CSAM scanning.** See the next section. Do this before launch.
9. **Check the first start.** The deployment logs list `[startup]` warnings and the verification providers that are on. A missing required variable stops the server with one message naming all of them.

Every variable, its default and whether production needs it is documented in [`.env.example`](.env.example).

## Media host and CSAM scanning (Cloudflare)

Cloudflare's free CSAM Scanning Tool hashes images **as they enter Cloudflare's cache** and checks them against known-abuse hash lists. It cannot see a login-gated, uncacheable response, so approved images are also served from a second hostname that is proxied by Cloudflare:

- The app lives on `theprojectnet.com`. `MEDIA_BASE_URL` (`https://media.joinpn.com`) is that hostname, on a **separate domain**: `joinpn.com` is hosted entirely on Cloudflare, redirects to `theprojectnet.com`, and serves media at `media.joinpn.com`. Session cookies belong to `theprojectnet.com`, so browsers never send them to the media host. It is a domain alias of the same Netlify site. `proxy.ts` lets it reach only `/m/*`, and `/m/*` does not exist on the main hostname.
- An approved image is served at `https://media.joinpn.com/m/<uploadId>/<full|thumb>.webp?e=<expiry>&s=<signature>`. The signature is an HMAC-SHA256 (key derived from `PN_SESSION_SECRET`, so there is no new secret) over `uploadId|variant|expiry`. The expiry is the end of the next six hour window, so every viewer gets the same URL (cacheable) and a URL is valid for 6 to 12 hours. Rotating `PN_SESSION_SECRET` invalidates every outstanding URL (new ones are issued on the next page view).
- `app/m/[id]/[file]/route.ts` verifies the signature in constant time, rejects expired URLs, and checks the database on every request that reaches the origin: the upload must still be `approved` and its owner not deleted. It reads no cookies. Responses are `public, max-age=<seconds until expiry>, s-maxage=<same>, immutable` (plus `Netlify-CDN-Cache-Control: no-store` on every response, so Netlify's own CDN never caches them: only Cloudflare does, and only Cloudflare can be purged; the header also tells the Next.js adapter to leave `Cache-Control` as is) with `nosniff`, `Content-Disposition: inline` and `Content-Security-Policy: default-src 'none'; sandbox`. Every refusal is `404` with `Cache-Control: no-store`.
- Held, pending and rejected images never get a media host URL. Owners and staff keep seeing them through the login-gated `/media/<id>`. For approved images `/media/<id>` (which inline markdown images use) answers `302` to the signed URL after the usual access checks.
- When an approved image is revoked (`revokeUpload` in `lib/moderation/uploads.ts`) or an account is purged, the app purges the cached URLs through Cloudflare's API (the two expiry buckets that can be live, both variants) if `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN` are set. Without them the origin stops serving the image immediately, but a copy Cloudflare already cached **can stay for up to 12 hours**. A copy in a member's own browser cache cannot be purged and can stay until its URL expires (also at most 12 hours).

### Operator steps

1. **Cloudflare DNS for `joinpn.com`.** Add `joinpn.com` to Cloudflare (free plan), then switch its nameservers at the registrar to the two Cloudflare gives you. Nothing needs recreating from the old Netlify zone for this domain. Create the records below. Only `media` and the redirect placeholders are proxied.
   - `CNAME` `media` to `theprojectnet.netlify.app`: **DNS only (grey cloud) first**, see step 3.
   - `A` `@` to `192.0.2.1` and `CNAME` `www` to `joinpn.com`, both **proxied (orange cloud)**: placeholders so Cloudflare can answer the redirect. Then Rules > Redirect Rules > *Hostname* is `joinpn.com` or `www.joinpn.com` > **Dynamic** redirect to `concat("https://theprojectnet.com", http.request.uri.path)` (or a static URL), status **301**, preserve the query string. Do not match `media.joinpn.com`.
   - The Resend records for `joinpn.com` (SPF, DKIM, MX for the sending domain) and any Clerk records you are given: **DNS only**.
2. **Netlify domain alias.** The site's primary domain is `theprojectnet.com`; `media.joinpn.com` is added as a domain alias (Domain management). Netlify only redirects between an apex and its own `www` automatically, not other subdomains, so the alias serves the media host as is. After the site is public, confirm: `curl -sI https://media.joinpn.com/m/x/full.webp` must answer `404` from the app, not a `301` to `theprojectnet.com`. If it redirects, add a domain-level rule in `netlify.toml` for that host.
3. **CNAME, DNS only first.** Wait until Netlify shows HTTPS provisioned for `media.joinpn.com` (Domain management > HTTPS), *then* switch the `media` record to **Proxied (orange cloud)**. Netlify renews its Let's Encrypt certificate over HTTP, so do not add a Cloudflare redirect or "Always Use HTTPS" rule for `media.joinpn.com` that would block `/.well-known/acme-challenge/`. If a renewal ever fails, Netlify emails you; switch the record back to DNS only until it renews.
4. **SSL/TLS.** SSL/TLS > Overview: encryption mode **Full (strict)**. HSTS is already sent by the app.
5. **Cache Rule.** Caching > Cache Rules > Create rule: *Hostname* equals `media.joinpn.com`; *Cache eligibility*: **Eligible for cache**; *Edge TTL*: **Use cache-control header if present, bypass cache if not** (respect the origin headers); *Browser TTL*: **Respect origin TTL**; *Cache key*: leave **query string** in the key (the signature and expiry are in the query string, so never choose "ignore query string"). The rule makes caching explicit instead of relying on Cloudflare's default list of cacheable file extensions.
6. **CSAM Scanning Tool.** Caching > Configuration > **CSAM Scanning Tool**: enable it and enter the notification email address that should receive match alerts (a monitored mailbox, ideally a role address). Accept Cloudflare's terms and fill in the contact details it asks for.
7. **Environment.** In Netlify set `MEDIA_BASE_URL=https://media.joinpn.com` for Production (and deploy previews if you want it there), then redeploy. Optional but recommended: `CLOUDFLARE_ZONE_ID` (the `joinpn.com` zone's Overview page) and `CLOUDFLARE_API_TOKEN` (create an API token from the "Cache Purge" template: Zone > Cache Purge > Purge, limited to this zone).
8. **Check.** The startup log shows "Media host: approved images are served from MEDIA_BASE_URL through Cloudflare" and no CSAM warning. Upload an image, then in the browser's network panel confirm it loads from `media.joinpn.com` with `cf-cache-status: MISS` on the first request and `HIT` on a reload.

**What this does and does not do.** Scanning happens on **first view of an approved image through Cloudflare's cache, not at upload**: an image nobody has opened has not been scanned yet (the uploader normally opens it first). An image that matches is blocked at Cloudflare's edge and the operator is emailed. **Operators must report confirmed matches to NCMEC (the CyberTipline) themselves**: Cloudflare does not file the report, and the origin still holds the bytes and the member's account (preserve evidence, remove the image and act on the account according to your legal obligations). Upload-time hash matching (Thorn Safer or PhotoDNA) can be added later through the existing `HashMatchProvider` (`lib/moderation/hash-match.ts`), which runs before anything is stored.

Because the media host is on a different domain from the app, browsers never send the Clerk session cookie to it; the media host never reads or sets cookies either, and Cloudflare keeps cookies out of the cache key. Cloudflare WAF or bot rules that challenge anonymous image requests on `media.joinpn.com` would break images: leave them off for that hostname.

Locally, leave `MEDIA_BASE_URL` unset (images load through `/media`), or set `MEDIA_BASE_URL=http://media.localhost:3000` to try the flow: browsers resolve `*.localhost` to your machine, so no hosts file is needed.

## Launch prerequisites still open

- **Cloudflare media host.** Follow "Media host and CSAM scanning" above before launch. Without `MEDIA_BASE_URL`, production startup warns that CSAM scanning via Cloudflare is not active and nothing matches images against known-abuse hashes (OpenAI moderation is not a substitute).
- GitHub and ORCID verification are untested against live OAuth apps.
- Clerk webhook delivery has been tested with signed requests in unit tests, not from a live Clerk endpoint.
- **First Netlify deploy.** The full Netlify build (`netlify build`) and the Netlify runtime (`netlify serve`: edge middleware, server function, Netlify Blobs uploads, a scheduled function) have been checked locally, not yet on a live site. After the first deploy, confirm in the Functions tab that `cron-maintenance` and `cron-digest` show their schedules, run one with "Run now", and upload a near-4 MB image (Netlify accepts about 4.5 MB of binary request body).
