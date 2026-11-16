# Architecture

How the code is organized and the rules it follows. The product itself is described in [SPEC.md](SPEC.md); the visual rules are in [design.md](design.md).

## Stack

- **Next.js 16** App Router, React 19, TypeScript (strict), Tailwind v4, pnpm. This Next.js differs from older versions: read `node_modules/next/dist/docs/` when unsure. `params` and `searchParams` are Promises, middleware is `proxy.ts`, and `LayoutProps<"/route">` and `PageProps<"/route">` are global helper types.
- **Clerk v7** (`@clerk/nextjs`). Clerk is active only when both keys exist (`clerkEnabled` in `lib/env.ts`). Otherwise a signed-cookie **development sign-in** is used locally (`lib/auth/identity.ts`). Every feature must work in both modes.
- **Drizzle** on Postgres. `getDb()` from `@/lib/db` returns PGlite (`.data/pglite`) locally and Neon in production. `lib/db/schema.ts` is the single source of truth; migrations live in `drizzle/`.
- **Zod 4** for validation, **Vitest** for tests, `@phosphor-icons/react` for icons, `motion/react` for animation (client leaves only, honoring `useReducedMotion()`).
- shadcn primitives in `components/ui`, restyled to our tokens.

## Layout

```
app/            routes. (app)/ is the signed-in shell; api/ holds uploads, cron, webhooks and OAuth callbacks
components/     UI by area, with ui/ for primitives
lib/            domain services by area: invites, identity, entries, feed, moderation, notifications, account, ...
drizzle/        SQL migrations
scripts/        migrate, seed-dev, founders:create
netlify/        scheduled functions that call the cron routes
test/           shared test fixtures
```

Domain logic is plain service functions in `lib/<area>` that take a database handle and run in transactions. Server actions and route handlers call them; UI never talks to the database directly. **Authorization lives in the services**, not only in middleware.

## Who is signed in

The `users` row decides access on every request, not the session alone (`lib/auth/viewer.ts`):

| Helper | Use |
| --- | --- |
| `getViewer` | The current member row, or null |
| `requireMember` | Any registered member, including one who has not finished onboarding |
| `requireActiveMember` | Every app page and every mutation |
| `requireStaff`, `requireFounder` | Moderator and founder only pages and actions |

Suspended, banned and deleted members, and members who asked to delete their account, lose access on their next request.

## Shared modules to reuse

- `lib/errors.ts`: throw `UserError(message, code)` for expected failures; server actions return `toResult(...)`.
- `lib/audit.ts`, `lib/notify.ts`, `lib/rate-limit.ts`: audit log, notifications and rate limits.
- `lib/invites/`: `service.ts` (issue, cancel, expire, redeem) and `slots.ts` (`getSlotSummary`; founders are unlimited).
- `lib/members/refs.ts`: `loadMemberRefs` for names, handles, avatars and the verified flag.
- `lib/entries/cards.ts`: `hydrateEntryCards` feeds `components/entry/entry-row.tsx`.
- `lib/format.ts`: member numbers, dates and excerpts. `lib/media.ts` and `lib/media-sign.ts`: image URLs.
- UI: `components/shell/page.tsx` (`Page`, `PageHeader`, `EmptyState`), `components/member/member-name.tsx` (name, verified seal, handle), `components/ui/field.tsx`.

## Rules that matter

- **Invitation slots are race free.** Issuing locks the issuer's `users` row, and a database trigger (`pn_enforce_invite_cap`) re-checks the cap as a backstop. Founders are exempt in both places.
- **Cancelled and expired invitations are deleted**, not kept. The daily issue limit is counted from the audit log so cancelling cannot get around it.
- **Lists use keyset pagination** and opaque cursors. Mutations that can repeat (signals, follows) are idempotent through unique constraints.
- **Visibility.** Any list of entries excludes deleted entries, hides moderator-hidden entries from everyone but the author and staff, requires an active author, and respects blocks in both directions.
- **Soft delete with tombstones** for entries and comments; account deletion purges content, uploads and the Clerk user after a 30 day grace period.
- **No third-party scripts.** The Content Security Policy is built per request in `proxy.ts` (`lib/security/csp.ts`).

## Uploads and media

Uploads go to `POST /api/uploads` (4 MB cap, because Netlify Functions accept about 4.5 MB of binary body). The server sniffs the real format, re-encodes through `sharp` (which drops all metadata), makes a full and a thumbnail WebP, stores both in Netlify Blobs under unguessable keys, and runs moderation. Blob storage has no public URLs, so every byte is streamed by our own routes:

- `/media/<id>` checks access and moderation status, then serves the image or redirects to a signed media-host URL.
- `/m/<id>/<variant>` is the Cloudflare-proxied media host route: signed, expiring, cookie-free, and re-checked against the database on every request that reaches the origin.

See [deployment.md](deployment.md#media-host-and-csam-scanning) for how Cloudflare fits in.

## Background jobs

Two Netlify scheduled functions call routes protected by `CRON_SECRET`:

| Function | Schedule | Route | Does |
| --- | --- | --- | --- |
| `cron-maintenance` | every 10 minutes | `/api/cron/maintenance` | retries held uploads, deletes expired invitations, purges accounts past their grace period, prunes rate-limit rows |
| `cron-digest` | daily, 14:00 UTC | `/api/cron/digest` | one email digest per member with unread notifications |

Netlify runs scheduled functions only for the published production deploy.

## Security model

- **Startup validation.** In production the server refuses to start with one message listing missing or unsafe configuration (`instrumentation.ts`, `lib/startup.ts`). It never runs during `next build`.
- **Clerk webhook** (`/api/webhooks/clerk`, signature verified) deletes Clerk accounts nobody invited, mirrors a verified email change, and starts account deletion when a Clerk user is deleted.
- **Data export** at `/api/account/export` (JSON, rate limited) and **account deletion** from Settings > Account.
- **Development sign-in** is impossible on a Netlify deploy, with Clerk configured, or with a real `DATABASE_URL` in a production build.

## Tests

Vitest, with `*.test.ts` files next to the code. Database tests use `createTestDb()` from `test/db.ts`, an in-memory PGlite with all migrations applied. Run a subset with `pnpm vitest run <path>`.
