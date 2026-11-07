# The Project Network

A private, invitation-only network where verified, real-name members share projects and research. Each member can invite at most ten people, ever.

- Product and engineering spec: [`docs/SPEC.md`](docs/SPEC.md)
- Code conventions, slice ownership and the design language: [`docs/BUILD.md`](docs/BUILD.md)
- Environment variables and Clerk dashboard setup: [`.env.example`](.env.example)

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind v4 with shadcn/Radix primitives, Drizzle ORM on Postgres (Neon in production, in-process PGlite locally), Clerk for passwordless auth (passkeys, magic links, Google), OpenAI moderation for images, Vercel Blob for media, Resend for email, Vercel Cron for digests and maintenance.

## Local development

No external services are needed locally. Without `DATABASE_URL` the app uses PGlite under `.data/pglite` (migrations apply automatically). Without Clerk keys it uses a development sign-in that is disabled in production.

```bash
pnpm install
pnpm seed:dev        # founders, ten members in an invite tree, sample entries
pnpm dev             # http://localhost:3000, sign in at /sign-in
pnpm test            # Vitest (416 tests, in-memory PGlite)
pnpm build
```

The seed prints usable invite codes so you can walk through `/join/<code>`, onboarding and verification.

## Production setup

1. Create a Neon database and set `DATABASE_URL`, then `pnpm db:migrate`.
2. Create a Clerk application: Restricted sign-up mode, passkeys + email magic links + Google, passwords off. Set the Clerk keys.
3. Create the two founders: set `FOUNDER_1_*` and `FOUNDER_2_*`, then `pnpm founders:create`. This also creates the four launch spaces.
4. Set `OPENAI_API_KEY`, `BLOB_READ_WRITE_TOKEN`, `RESEND_API_KEY`, `MAIL_FROM`, `CRON_SECRET`, `PN_SESSION_SECRET`, `NEXT_PUBLIC_APP_URL`, and optionally the GitHub and ORCID OAuth credentials.
5. Deploy to Vercel. `vercel.json` schedules the digest and maintenance crons.

## Launch blockers still open

- CSAM hash matching for uploads (SPEC §5.2) is not integrated.
- GitHub and ORCID verification are untested against live OAuth apps.
