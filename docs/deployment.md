# Deployment

Production runs on **Netlify** (the app, functions, edge middleware and scheduled functions) with **Neon** (Postgres), **Clerk** (sign-in), **Resend** (email), **OpenAI** (image moderation) and **Cloudflare** (the media hostname). Every variable is documented in [`.env.example`](../.env.example).

The domains: `theprojectnet.com` is the site. `joinpn.com` is hosted entirely on Cloudflare: it redirects to the site, serves images at `media.joinpn.com`, and sends email.

## Order of work

1. [Neon](#neon), then run migrations
2. [Clerk](#clerk)
3. [Resend](#resend)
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

## Resend

Add `joinpn.com` as the sending domain and create the SPF and DKIM records Resend lists in the Cloudflare zone, **DNS only**. Do not touch the apex MX or SPF records that belong to Cloudflare Email Routing. Set `RESEND_API_KEY` (a key restricted to sending from `joinpn.com`) and `MAIL_FROM="The Project Network <hello@joinpn.com>"`. Cloudflare Email Routing forwards `hello@` and `support@` to a real mailbox.

## Variables

Required in production (the server refuses to start without them, with one message listing what is missing):

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | `https://theprojectnet.com`, no trailing slash |
| `DATABASE_URL` | Neon pooled connection string |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk production keys |
| `PN_SESSION_SECRET` | 32+ random characters (`openssl rand -base64 32`); also derives the media signing key |
| `CRON_SECRET` | 16+ random characters; bearer secret for the cron routes |
| `RESEND_API_KEY`, `MAIL_FROM` | Email |
| `OPENAI_API_KEY` | Image moderation (without it every image is held for human review) |

Recommended: `CLERK_WEBHOOK_SIGNING_SECRET`, `CLERK_JWT_KEY`, `SUPPORT_EMAIL` (shown to suspended members, and where member bug reports are emailed), `INVITE_LINK_BASE_URL` (`https://joinpn.com`, for short invitation links, once the redirect below keeps the path), `MEDIA_BASE_URL`, `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN`. Optional: `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (callback `<app url>/api/verify/github/callback`), `ORCID_CLIENT_ID` and `ORCID_CLIENT_SECRET` (redirect `<app url>/api/verify/orcid/callback`). Without GitHub and ORCID, members can verify with a domain only, so set them up. Optional: `GOOGLE_SITE_VERIFICATION` and `BING_SITE_VERIFICATION` (see Search consoles below). Recommended: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` for push notifications (`pnpm exec web-push generate-vapid-keys`; subject `mailto:support@joinpn.com`). Generate them once and keep them: new keys stop delivery to every device until each member turns push on again. The private key is a secret: Production context only.

## Netlify

Add the site from the GitHub repository. `netlify.toml` sets the build (`pnpm build`, Node 24) and Netlify installs its Next.js adapter itself.

- **Variables:** set them in Site configuration > Environment variables with the **Functions** scope included (variables in `netlify.toml` never reach functions). Keep the secrets (database, Clerk secret, Resend, OpenAI) to the **Production** context only: deploy previews build but are not meant to run the app against production data.
- **Domains:** `theprojectnet.com` is the primary domain on Netlify DNS (set the four nameservers Netlify shows at the registrar). `media.joinpn.com` is added as a domain alias.
- **Scheduled functions** run only for the published production deploy: `cron-maintenance` every 10 minutes and `cron-digest` daily at 14:00 UTC. Test one with "Run now" in the Functions tab.
- **Builds cost credits** (15 per production deploy). `netlify.toml` skips builds for pushes that only change docs and images.
- **Visitor access:** a new site is team-login protected. Turn that off (Site configuration > Access & security) to go public. Until then Clerk webhooks, OAuth callbacks and cron calls get a 401.

## Pull request reviewer

Optional. Every push to a non-draft pull request from this repository is reviewed by **OpenCode** running **Kimi K3.1 Pro** (`morph-kimik31`, reasoning effort high) through **Morph**, inside a **Daytona** sandbox. It leaves inline comments on changed lines, never repeats a finding it already posted, and never approves or requests changes. It also sets a `pr-review` commit status (pending while it works, success or failure after).

How it runs: GitHub calls the background function `netlify/functions/pr-review.mts` (up to 15 minutes, the 202 goes back at once). The function checks the webhook signature, downloads the commit's tarball with the GitHub token, and starts a Daytona sandbox that can reach only `api.morphllm.com`. It uploads the checkout and the diff, runs OpenCode with read-only tools (no edits, shell or web), reads the JSON findings back, deletes the sandbox, and posts the review itself. The sandbox holds the Morph key and nothing else: no GitHub credential. If a newer push arrives while a review runs, the old review is dropped.

1. **Variables** (Functions scope, Production context; see `.env.example`): `PR_REVIEW_WEBHOOK_SECRET`, `PR_REVIEW_GITHUB_TOKEN` (fine-grained, this repository only: Contents read, Pull requests write, Commit statuses write), `MORPH_API_KEY` (a key used only for reviews) and `DAYTONA_API_KEY`.
2. **Webhook:** repository Settings > Webhooks > Add webhook. Payload URL `https://theprojectnet.com/.netlify/functions/pr-review`, content type `application/json`, the secret above, and only the **Pull requests** event.
3. **First run:** Daytona builds the sandbox image (Node and OpenCode) once and reuses it, so the first review after this deploy can take a few minutes longer. Check the Functions tab log (lines start with `[pr-review]`) and Daytona's sandbox list if a review does not appear.

The function runs only on the production deploy, so reviews start after this is merged to `main` and deployed. It ignores drafts and pull requests from forks, which cannot see the secrets anyway. Pull request titles, descriptions, diffs and file contents are sent to Morph, and the checkout is held by Daytona for the length of the review.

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
   - Resend and Email Routing records: **DNS only**.
3. **Redirect rule:** hostname is `joinpn.com` or `www.joinpn.com` redirects (301, preserve query string) to `concat("https://theprojectnet.com", http.request.uri.path)`. It must not match `media.joinpn.com`. The path must be kept: with `INVITE_LINK_BASE_URL=https://joinpn.com`, an invitation link is `https://joinpn.com/PN-XXXX-XXXX`, which Cloudflare sends to `https://theprojectnet.com/PN-XXXX-XXXX`, and the app (`proxy.ts`) sends on to `/join/PN-XXXX-XXXX`. Check `curl -sI https://joinpn.com/PN-TEST-0000` answers a redirect whose `location` ends in `/PN-TEST-0000`, and only then set the variable. A rule that redirects to a fixed URL drops the code.
4. **SSL/TLS:** mode **Full (strict)**. Leave "Always Use HTTPS" off and do not redirect `media.joinpn.com`, because Netlify renews its certificate over HTTP.
5. **Cache rule** for hostname `media.joinpn.com`: eligible for cache, Edge TTL "use cache-control header if present, bypass cache if not", Browser TTL "respect origin", and leave the **query string in the cache key** (the signature lives there).
6. **CSAM Scanning Tool** (Caching > Configuration): enable it with a monitored notification address.
7. **Security:** Bot Fight Mode off and no WAF rules that challenge `media.joinpn.com` (anonymous image requests must pass untouched).
8. **API token** for cache purge: Zone > Cache Purge > Purge, limited to the `joinpn.com` zone. Set it, with the Zone ID, in Netlify.
9. **Check:** upload an image and confirm it loads from `media.joinpn.com` with `cf-cache-status: MISS` then `HIT`. Confirm `curl -sI https://media.joinpn.com/m/x/full.webp` answers 404 from the app and not a redirect.

**What this does and does not do.** Scanning happens on the first view of an approved image through Cloudflare's cache, not at upload. A match is blocked at Cloudflare's edge and the operator is emailed. **Operators must report confirmed matches to NCMEC (the CyberTipline) themselves**: Cloudflare does not file the report, and the origin still holds the bytes and the account (preserve evidence, remove the image and act on the account as your legal obligations require). Upload-time matching (Thorn Safer or PhotoDNA) can be added through `HashMatchProvider` in `lib/moderation/hash-match.ts`.

Locally, leave `MEDIA_BASE_URL` unset, or set `http://media.localhost:3000` to try the flow (browsers resolve `*.localhost` to your machine).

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
- `cron-maintenance` and `cron-digest` show their schedules in the Functions tab.
- An upload near 4 MB works.
- The Clerk webhook endpoint shows a successful test delivery (after the site is public).
- GitHub and ORCID verification have been tried against the live OAuth apps.
- With the VAPID keys set, turn push on in Settings > Preferences on a phone (on iPhone, from the Home Screen app) and get a notification from another account's comment.
- `/robots.txt` names the sitemap, `/sitemap.xml` lists the four public pages, and `curl -I https://theprojectnet.com/home` shows `X-Robots-Tag: noindex, nofollow`.

## Operations

- **Backups:** Neon point-in-time restore. Members can export their own data.
- **Credits:** watch Netlify usage; auto-recharge is off by default and the site pauses when credits run out.
- **Costs to know:** Resend's free tier is 3,000 emails a month and 100 a day, Neon's free tier suspends compute under steady load, and passkeys need Clerk Pro.
