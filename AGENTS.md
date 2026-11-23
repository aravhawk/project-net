<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# The Project Network

An invite-only network where members share projects and research under their real names. Next.js 16 App Router, Drizzle on Postgres, Clerk, Netlify. This file holds what is not obvious from the code: commands, decisions, and where to look. Keep it short, and change it when a decision changes.

## Commands

```bash
pnpm dev                      # local app: embedded database, development sign-in, console email
pnpm seed:dev                 # demo members, entries and invitation codes
pnpm lint && pnpm typecheck && pnpm test
pnpm vitest run <path> --pool=forks --maxWorkers=1    # one file; the safe form on a small machine
pnpm db:generate | pnpm db:migrate                    # schema changes; see CONTRIBUTING.md
pnpm founders:create | pnpm tombstones:prune          # one-off scripts (docs/deployment.md, scripts/)
pnpm --dir sandbox/runner install --frozen-lockfile   # once, so the runner's tests and typecheck can run (CI does it)
```

## Where to look

- `docs/architecture.md`: modules, auth helpers, uploads, jobs, security model. Read before adding a feature.
- `docs/design.md`: tokens, type, copy rules. Read before touching UI.
- `docs/operations.md`: live infrastructure, where every env var and secret lives, product rules and what is not decided. **Read this before touching infra, env or secrets.**
- `docs/SPEC.md`: what the product is and why. `docs/deployment.md`: services, DNS, launch checklist.
- `CONTRIBUTING.md`: workflow and conventions. `.env.example`: every variable.

## Product decisions (ask before reversing)

- **Invitations.** Each member has 10 for life; administrators and outreach members are unlimited. There is no daily limit; the lifetime cap is the only one. Outreach is not staff and is never shown publicly, and leaving outreach resets the count (`users.invite_reset_at`): earlier invitations stay acceptable but stop taking slots. Cancelled and expired invitations are deleted, never kept. A deleted member who invited nobody is erased entirely and the inviter's slot comes back (no invite farming through spare emails); only one who invited someone stays as a "Former member" in the lineage.
- **Verification is optional.** Members are active when they register. GitHub, ORCID or a domain earns a checkmark; do not gate features on it without asking.
- **Privacy of lineage.** Never show publicly who invited whom, and avoid public rank or privilege labels (no "administrator" badges or role rows).
- **Minimum age is 13.** Registration requires confirming it, plus accepting the terms, privacy policy and code of conduct (`lib/identity/register.ts`). Bump `LEGAL_UPDATED` in `lib/legal.ts` when `/terms` or `/privacy` change, and keep them true to what the code does.
- **Legal pages follow the code.** `/terms`, `/privacy` and `/conduct` describe what the product really does, and a mismatch is a liability. In the same pull request as any change that touches what we collect, store, keep or delete, who can see it, cookies or storage, third-party services (Clerk, Neon, Netlify, Cloudflare, email, analytics), uploads and moderation of them, notifications and email, invitations and accountability, account deletion or the age limit, or what members may or may not do, update the affected page (bump `LEGAL_UPDATED` when `/terms` or `/privacy` change; `/conduct` has no date), and fix `docs/SPEC.md` if it disagrees. If unsure whether a change counts, read the pages and decide, then say so in the pull request.
- **The verified checkmark follows the name everywhere**, staff and admin views included. Use `MemberName` or `StaffMember`; where a query returns a bare name, select `verified` too and render `VerifiedMark` (`components/member/verified-mark.tsx`). Its vertical alignment lives in the component (inline or in a flex row); never add `align-*` or translate classes at the call site, and pass `display` after serif headings.
- **Real names** are always shown. There are no passwords; passkeys are off (they need Clerk Pro).
- **Search is the command palette** (Cmd or Ctrl K, "/", or the search button on a phone). There is no search page: `/search` only redirects old links, and a tag lives at `/tags/[tag]`. Show shortcuts as keycaps (`components/ui/kbd.tsx`) with `useModifierKey()` choosing Cmd or Ctrl, never as one monospace string.
- **Builder agents** (`docs/agents.md`, `docs/agents-protocol.md`). Members never see dollars or model names, only percent of their own month. Usage comes from Go's `opencode.allowance`, never an estimate in the ledger. Portfolio drafts (no sandbox) run as a job in the LLM proxy Worker; every line must cite a numbered source and `checkAnswer` (`lib/agents/portfolio.ts`) is the only judge of a draft, so change a rule there and in the prompt together. Every model call names a role through `lib/agents/models.ts`; nothing else names a provider. The Go key lives only in the LLM proxy Worker, the loop runs inside the sandbox, and member apps are served from a separate apps domain. Launch Kit works only on public repositories the member owns; the sandbox gets a read-only token for one repository that only the runner holds (never project code) and that is minted, and used, only right after GitHub confirms again with that token that the repository is still public and shared, so a repository made private stops the run, and only `openLaunchKitPullRequest` (after the member clicks) writes to GitHub with the app's own token. A remix is a run with `parent_run_id` set to the original's finished run; `linkRunToEntry` records the `remixes` row when it is posted, and the tree shows names only. Covers are screenshots, GIFs and charts only, never generated images. Agents are live only when all five of `E2B_API_KEY`, `AGENT_PROXY_SECRET`, `LLM_PROXY_URL`, `APPS_WORKER_URL` and `APPS_DOMAIN` are set (`docs/operations.md`). Run the whole UI locally with `pnpm dev`: the fake sandbox replays a recorded run (`/build/_lab` shows every component state).
- **One reaction**, the Signal. No ads, no algorithmic ranking.
- **Copy and look.** Calm sentence case, no em or en dashes in visible text, one accent color, soft 10px corners (never pills). Write plain, specific sentences about what happens and who does it; a sentence that would fit any product gets rewritten, and every claim must match the code. Details in `docs/design.md`.

## Platform decisions

- **Hosting is Netlify**, with Neon as the database. Not Vercel; no Netlify Database. Production secrets are production-only; deploy previews are build checks and do not run the app.
- **Two domains.** `theprojectnet.com` is the app. `joinpn.com` lives on Cloudflare: media (`media.joinpn.com`), a redirect to the app, and email. Keep media off the app domain so session cookies never reach it.
- **Member apps live at `https://<slug>.joinpn.com`** (member-apps Worker, R2). The slug is the name the member picks, unique across members, claimed with the run (`app_slugs`), held 30 days after a deletion; it is also the deploy authority, so never mint a token for a slug without that record. `lib/agents/app-slug.ts` is the one rules and reserved-names file for the app and the Worker: **any new DNS record in the `joinpn.com` zone must be added to `RESERVED_SLUGS` in the same change.** Never move the app or sign-in onto `joinpn.com`, and keep it cookie-free: member code runs there and must never share a registrable domain with the app's cookies.
- **Uploads cap at 4 MB** (Netlify accepts about 4.5 MB of request body). Every image is served by our own routes; storage has no public URLs.
- **Production deploys cost Netlify credits.** Batch changes; docs-only pushes are skipped.
- **The service worker must never cache signed-in pages, API calls, media or anything with cookies**, and must keep navigation preload off: with it on, every page the worker leaves alone is requested twice, which broke the one-time GitHub and ORCID sign-in codes.
- **No route-level `loading.tsx`.** React holds a page back about 300ms after it shows a fallback, so on fast pages a skeleton made navigation slower. The current page stays until the next is ready, and `components/shell/navigation-progress.tsx` is the feedback for a slow one. Use `<Suspense>` inside a page only for genuinely slow parts.
- **Keep the client bundle and the function small.** Client components import constants from `lib/*/limits.ts`, never from a `validation.ts` (that pulls in zod, about 34 KB gzipped, onto every page). The landing page animates with CSS, not an animation library. pglite is excluded from the server trace in `next.config.ts` because production never loads it (about 20 MB off every cold start). Check a change with `pnpm build && pnpm exec next analyze --output`.
- **Tests share one PGlite per file.** `createTestDb()` (`test/db.ts`) truncates every table instead of booting a new database, because booting PGlite costs seconds and used to make CI take 6 to 8 minutes. Do not create a PGlite per test; tests that need DDL or a second database should build their own instance.
- **Local PGlite needs pg_trgm.** Migration 0006 creates trigram indexes, so any script that opens a PGlite database must pass `{ extensions: { pg_trgm } }` (`lib/db/core.ts` and `test/db.ts` do), or writes to `entries` fail.
- **Index order must match the query.** Drizzle's `.desc()` in an index is `DESC NULLS LAST`, but `desc()` in a query is `NULLS FIRST`; write `.desc().nullsFirst()` in the index or Postgres scans and sorts (`lib/db/indexes.test.ts` checks the feeds).
- **Dev module copies.** In `next dev` each route and server action gets its own copy of a module, so state kept in a module variable is not shared. The sandbox provider lives on `globalThis` (`lib/agents/sandbox/index.ts`) for that reason: the fake sandbox's files must be the ones the dev preview route serves.
- **Haptics** are added with `data-haptic="kind"` or `haptic(kind)`. Toasts and inline `role="alert"` errors already play their outcome haptic (`HapticsProvider`), so never add one beside `toast.error`, `toast.success` or a `Field` error.
- **Agent interface.** The builder agent components live in `components/agents/` (plain props, no fetching) and fold events through `lib/agents/run-view.ts`. `/build/_lab` (folder `%5Flab`, because a leading underscore would make Next treat it as private; 404 in production) shows every state of each. Grids that hold long single-line text need `grid-cols-1`, or the track grows to the text's width and overflows.
- **Pull to refresh** is `components/shell/pull-to-refresh.tsx` in the signed-in layout (`router.refresh()`, touch only). Mark a swipeable or scrollable area that must keep its own vertical drag with `data-no-pull-refresh`.

## Working agreements

- Branch, open a pull request, merge with a merge commit. Run lint, typecheck and tests first.
- Look at neighboring code and reuse the existing helpers before writing new ones. The conventions here are defaults, not dogma: if one does not fit your case, do the sensible thing and say why in the pull request.
- Prefer small, focused changes. Do not restyle or restructure code outside your task.
- Never commit secrets or personal data. New environment variables go in `.env.example` and `docs/deployment.md`.
- When you learn something a future agent would trip over, add one line here instead of a new document.
