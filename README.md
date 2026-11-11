# The Project Network

A private, invitation-only network where verified, real-name members share projects and research. Each member can invite at most ten people, ever.

- Product and engineering spec: [`docs/SPEC.md`](docs/SPEC.md)
- Code conventions, slice ownership and the design language: [`docs/BUILD.md`](docs/BUILD.md)
- Environment variables and Clerk dashboard setup: [`.env.example`](.env.example)

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind v4 with shadcn/Radix primitives, Drizzle ORM on Postgres (Neon in production, in-process PGlite locally), Clerk for passwordless auth (passkeys, magic links, Google), OpenAI moderation for images, Vercel Blob for media, Resend for email, Vercel Cron for digests and maintenance.

## Local development

No external services are needed locally. Without `DATABASE_URL` the app uses PGlite under `.data/pglite` (migrations apply automatically). Without Clerk keys it uses a development sign-in that is disabled in production (never on a Vercel deployment, never with Clerk configured, never with a real `DATABASE_URL` in a production build).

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

- **Content Security Policy** is built per request in `proxy.ts` (`lib/security/csp.ts`): a nonce plus `strict-dynamic` for scripts, `frame-ancestors 'none'`, `object-src 'none'`, `form-action 'self'`, images only from the app, Clerk's Frontend API (derived from the publishable key), `img.clerk.com` and Cloudflare Turnstile. Every page renders per request because a nonce needs it. `style-src` keeps `'unsafe-inline'` because Clerk, shiki and KaTeX emit inline styles.
- **Access** is decided by our `users` row on every request, not by the session alone: suspended, banned, deleted members and members who asked to delete their account lose access on the next request.
- **Startup validation**: in production runtime the server refuses to start with one message listing missing or unsafe configuration (`instrumentation.ts`, `lib/startup.ts`). It never runs during `next build`.
- **Account data**: Settings > Account has "Download your data" (`/api/account/export`, JSON, five a day) and "Delete account" (confirm by typing the handle). Deletion starts a 30 day grace period, signs the member out, and can be cancelled by signing in again. After 30 days the maintenance cron removes the member's content, uploads and Clerk user and turns the member record into a tombstone ("Former member") so the invite lineage stays intact.
- **Clerk webhook** `/api/webhooks/clerk` (signature verified): deletes Clerk accounts that nobody invited, mirrors a verified email change, and starts account deletion when a Clerk user is deleted.

## Production setup

1. **Neon.** Create a project and database. Copy the pooled connection string (host contains `-pooler`) into `DATABASE_URL`, then run `pnpm db:migrate` once from your machine with `DATABASE_URL` exported.
2. **Clerk.** Create a production instance and follow the dashboard checklist at the end of [`.env.example`](.env.example): Restricted sign-up mode, passkeys and email links and Google, **passwords off**, self-deletion off, bot protection on, the production domain, and the webhook endpoint `https://<your-domain>/api/webhooks/clerk` with events `user.created`, `user.updated`, `user.deleted`. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and (after the endpoint exists) `CLERK_WEBHOOK_SIGNING_SECRET`.
3. **Founders.** Set `FOUNDER_1_*` and `FOUNDER_2_*`, then run `pnpm founders:create` with `DATABASE_URL` and `CLERK_SECRET_KEY` exported. It creates the member record and the Clerk user for each founder and the four launch spaces. It refuses to run against a database without Clerk configured.
4. **Vercel Blob.** Create a **private** Blob store and connect it to the project; `BLOB_READ_WRITE_TOKEN` is added automatically. Images are never linked by URL: every byte is streamed through `/media` after an access check.
5. **Resend.** Add and verify your sending domain (SPF and DKIM), then set `RESEND_API_KEY` and `MAIL_FROM` to an address on that domain.
6. **Secrets.** `OPENAI_API_KEY` (image moderation), `PN_SESSION_SECRET` (`openssl rand -base64 32`), `CRON_SECRET` (random, 16+ characters), `NEXT_PUBLIC_APP_URL` (`https://...`, no trailing slash), optionally `SUPPORT_EMAIL`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` (callback `<app url>/api/verify/github/callback`) and `ORCID_CLIENT_ID`/`ORCID_CLIENT_SECRET` (redirect `<app url>/api/verify/orcid/callback`). Without GitHub and ORCID, members verify with a domain only.
7. **Vercel.** Import the repository and set every variable above for the Production environment. Preview deployments need a database, Clerk keys and secrets too (vendor keys may be missing there). `vercel.json` schedules `/api/cron/digest` daily and `/api/cron/maintenance` every 10 minutes (a plan that allows sub-daily crons); Vercel sends `Authorization: Bearer $CRON_SECRET` itself.
8. **Check the first start.** The deployment logs list `[startup]` warnings and the verification providers that are on. A missing required variable stops the server with one message naming all of them.

Every variable, its default and whether production needs it is documented in [`.env.example`](.env.example).

## Launch prerequisites still open

- **CSAM hash matching for uploads is a launch blocker (SPEC §5.2).** Images are moderated with OpenAI, but nothing yet matches them against known-abuse hashes. The planned route is the Cloudflare CSAM Scanning Tool: it scans images that are cached and served through a Cloudflare zone, so the media hostname must be a Cloudflare-proxied hostname with caching enabled for approved images and the tool switched on with the NCMEC reporting details configured. Today `/media` streams from a private store behind a login and answers with `Cache-Control: private`, so a CDN would not cache (and therefore not scan) it: decide between serving approved images through a cacheable media hostname or hash-matching at upload time with Thorn Safer or PhotoDNA before launch.
- GitHub and ORCID verification are untested against live OAuth apps.
- Clerk webhook delivery has been tested with signed requests in unit tests, not from a live Clerk endpoint.
