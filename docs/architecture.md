# Architecture

How the code is organized and the rules it follows. The product itself is described in [SPEC.md](SPEC.md); the visual rules are in [design.md](design.md).

## Stack

- **Next.js 16** App Router, React 19, TypeScript (strict), Tailwind v4, pnpm. This Next.js differs from older versions: read `node_modules/next/dist/docs/` when unsure. `params` and `searchParams` are Promises, middleware is `proxy.ts`, and `LayoutProps<"/route">` and `PageProps<"/route">` are global helper types.
- **Clerk v7** (`@clerk/nextjs`). Clerk is active only when both keys exist (`clerkEnabled` in `lib/env.ts`). Otherwise a signed-cookie **development sign-in** is used locally (`lib/auth/identity.ts`). Every feature must work in both modes.
- **Drizzle** on Postgres. `getDb()` from `@/lib/db` returns PGlite (`.data/pglite`) locally and Neon in production. `lib/db/schema.ts` is the single source of truth; migrations live in `drizzle/`.
- **Zod 4** for validation, **Vitest** for tests, `@phosphor-icons/react` for icons, and plain CSS for animation (no animation library; reduced motion is handled once in `app/globals.css`).
- shadcn primitives in `components/ui`, restyled to our tokens.

## Layout

```
app/            routes. (app)/ is the signed-in shell; api/ holds uploads, cron, webhooks and OAuth callbacks
components/     UI by area, with ui/ for primitives
lib/            domain services by area: invites, identity, entries, feed, moderation, notifications, account, ...
drizzle/        SQL migrations
scripts/        migrate, seed-dev, founders:create, tombstones:prune
netlify/        scheduled functions that call the cron routes, and the Portfolio background function
cloudflare/     the LLM proxy and member-apps Workers (deployed by hand with Wrangler, never by Netlify)
sandbox/        runner/ (the agent loop that runs inside a sandbox) and template/ (the E2B image)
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
| `requireStaff`, `requireAdministrator` | Moderator and administrator only pages and actions. Outreach is not staff: it only lifts the invitation limit (`hasUnlimitedInvites` in `lib/roles.ts`) |

Suspended, banned and deleted members, and members who asked to delete their account, lose access on their next request.

## Shared modules to reuse

- `lib/errors.ts`: throw `UserError(message, code)` for expected failures; server actions return `toResult(...)`.
- `lib/audit.ts`, `lib/notify.ts`, `lib/rate-limit.ts`: audit log, notifications and rate limits.
- `lib/invites/`: `service.ts` (issue, cancel, expire, redeem) and `slots.ts` (`getSlotSummary`; administrators are unlimited).
- `lib/members/refs.ts`: `loadMemberRefs` for names, handles, avatars and the verified flag.
- `lib/entries/cards.ts`: `hydrateEntryCards` feeds `components/entry/entry-row.tsx`.
- `lib/format.ts`: member numbers, dates and excerpts. `lib/media.ts` and `lib/media-sign.ts`: image URLs.
- UI: `components/shell/page.tsx` (`Page`, `PageHeader`, `EmptyState`), `components/member/member-name.tsx` (name, verified seal, handle), `components/ui/field.tsx`.

## Rules that matter

- **Invitation slots are race free.** Issuing locks the issuer's `users` row, and a database trigger (`pn_enforce_invite_cap`) re-checks the cap as a backstop. Administrators and outreach members are exempt in both places, and only invitations created since a member last left outreach (`users.invite_reset_at`) count.
- **Cancelled and expired invitations are deleted**, not kept. There is no daily issue limit: the lifetime slot cap is the only one.
- **Lists use keyset pagination** and opaque cursors. Mutations that can repeat (signals, follows) are idempotent through unique constraints.
- **Visibility.** Any list of entries excludes deleted entries, hides moderator-hidden entries from everyone but the author and staff, requires an active author (one who has asked to delete their account counts as gone for every other member, on detail pages and in comment threads as well as lists), and respects blocks in both directions. Staff may delete a member's entries and comments, but only an administrator may delete another staff member's (`assertCanModerateContent`; the delete control follows the same rule).
- **Soft delete with tombstones** for entries and comments; account deletion purges content, uploads and the Clerk user after a 30 day grace period, or at once when an administrator deletes the account (`deleteAccountNow`, same erasure, which also frees GitHub, ORCID and domain connections). A member who invited nobody is then removed completely, with the invitation they joined with, so the inviter's slot is returned; one who invited someone stays as a "Former member" tombstone so the lineage below holds.
- **No third-party scripts.** The Content Security Policy is built per request in `proxy.ts` (`lib/security/csp.ts`).

## Uploads and media

Uploads go to `POST /api/uploads` (4 MB cap, because Netlify Functions accept about 4.5 MB of binary body). The server sniffs the real format, re-encodes through `sharp` (which drops all metadata), makes a full and a thumbnail WebP, stores both in Netlify Blobs under unguessable keys, and runs moderation. Blob storage has no public URLs, so every byte is streamed by our own routes:

- `/media/<id>` checks access and moderation status, then serves the image or redirects to a signed media-host URL.
- `/m/<id>/<variant>` is the Cloudflare-proxied media host route: signed, expiring, cookie-free, and re-checked against the database on every request that reaches the origin.

Images inside entry and comment bodies are stored as `/media/<id>`. When a page is read, `lib/entries/inline-media.ts` looks them up in one query and points approved ones straight at the signed media-host URL, with their width and height, so the browser skips the redirect and the text does not jump. Anything not approved keeps its `/media/<id>` src.

See [deployment.md](deployment.md#media-host-and-csam-scanning) for how Cloudflare fits in.

## Builder agents

Five agents that build with members (Ship It, Remix, Launch Kit, Portfolio, Build Weekends). The product is in [agents.md](agents.md) and the wire contract between the pieces in [agents-protocol.md](agents-protocol.md); this is how the code is laid out.

| Piece | Where | Notes |
| --- | --- | --- |
| Run, event and usage tables | `lib/db/schema.ts`: `agent_runs`, `agent_events`, `agent_event_batches`, `agent_requests`, `usage_ledger`, `agent_sandboxes`; `users.lifetime_tokens` | Account deletion and the data export cover them. The export holds each run's plan, its events in order (generated source included) and one entry per model call |
| Models | `lib/agents/models.ts` | The only file that names a provider or model. Everything else asks for a role (`plan`, `build`, `read`, `write`, `write_formal`, `rescue`) |
| Usage and caps | `ledger.ts`, `metering.ts`, `estimates.ts`, `peak.ts`, `limits.ts` | Percent of the Go pool, from `opencode.allowance`. A member's month is 2.25% of it, weekly cap half that, pool guard 16% in five hours. Base grants add up to at most 90% of the pool a month (`POOL_BASE_LIMIT_PCT`, enforced in `ensureLedger` under a lock per month: a member whose first use would pass it gets what is left, maybe nothing); the other 10% only funds weekend bonuses. Authorizing a call takes the member's row lock and refuses when the allowance minus the calls already in flight (`agent_authorizations`, `CALL_EXPOSURE_PCT` each) is spent; the ledger is only ever debited from what Go reports. Every share of a month shown to a member uses the grant plus bonus of the month it happened in (`periodTotals`). The weekly recovery time is when enough charged spend has aged out to get under the cap. `agent_requests.agent` keeps the kind of build on each call, so Settings > Usage survives deleting a build |
| Runs | `runs.ts` | `createRun` (counts and inserts under the member's row lock), `cancelRun`, `ingestEvents` (the only writer of `agent_events`; a repeated `batchId` is ignored), `getQueueInfo` |
| Placement | `scheduler.ts`, `sandbox/tenancy.ts` | Claims queued runs under an advisory lock, one Linux user per run, at most two per sandbox, ten sandboxes |
| Sandboxes | `sandbox/`: `types.ts`, `e2b.ts`, `fake.ts` | `SandboxProvider` is the seam. `getSandboxProvider()` returns E2B when configured, the fake in development, and throws in production without a key |
| Events | `events.ts`, `event-schema.ts`, `run-view.ts` | One event type from the runner to the run page |
| Runner | `sandbox/runner` (its own package, bundled to `pn-runner`) | The agent loop inside the sandbox: Pi session on the `plan`, `build`, `read`, `write` and `rescue` roles through the proxy, loop guard, build, preview, screenshot, deploy, source upload. Imports `events.ts`, `runner-config.ts` and `models.ts` by relative path. Not a dependency of the app: install it with `pnpm --dir sandbox/runner install` |
| Workers | `cloudflare/llm-proxy`, `cloudflare/member-apps` | Hold the Go key and serve member apps (and keep each app's saved source for edits and remixes). Import `lib/agents/signing.ts`, `events.ts` and `go-client.ts` by relative path |
| Interface | `components/agents/`, `/build/_lab` (development only) | Primitives with a lab page that shows every state |

**Where the loop runs.** Agent loops never run in Netlify functions. A run's loop runs inside its E2B sandbox as the run's own Linux user, the **controller**. The sandbox has no service-wide keys. Everything the project or the model directs (installs, builds, the model's shell commands) runs as a second, unprivileged user of the same tenant, the **worker**, which the controller reaches through a sudo rule that allows nothing else; the controller reads `run.json` once and deletes it, keeps the run token in its own environment, and gives the worker an environment built from an allowlist (`sandbox/runner/src/env.ts`, `worker.ts`). The model's file tools run in the runner itself, so they refuse any path that resolves outside the project (`confine.ts`). The preview, the screenshot and the deploy use a private copy of the build's regular files; a link or special file in the output fails the run (`snapshot.ts`). Model calls go to the LLM proxy Worker, which asks the app (`/api/agents/internal/authorize`) whether the run may spend, calls Go with the key it holds, and reports the cost back (`/usage`). Events reach the app the same way (`/events`). All calls between Workers and the app carry an HMAC over the body (`lib/agents/signing.ts`); `/api/agents/internal/*` skips Clerk in `proxy.ts` for that reason.

**Fake mode.** With no E2B key (`agentsMode()` is `fake`, development only) the fake sandbox replays a recorded Ship It run (`lib/agents/replay`) through the same `ingestEvents` and `recordRequest` the proxy feeds, and serves the app it "built" from `/api/agents/dev-preview/<run>/`. Tests use the same fake with `speed: 0`. In a production runtime without the configuration agents are `off`.

**Pages.** `/build` is the hub (prompt box, usage meter, the member's runs, a recorded example run until they have one). `/build/[runId]` is the run page: `lib/agents/run-page.ts` folds the stored events into a `RunView` for the first paint and `components/agents/live-run.tsx` follows the stream with the same reducer (`run-view.ts`). A queued run shows its place in line, a finished one offers a change (`startEditAction`: a new run with `parent_run_id`, started from the stored source) and "Publish as a project" (`/new?kind=project&fromRun=<id>` prefills the composer from `getPublishDraft`). A stopped or failed run is started again with `retryRunAction`. The preview frame loads the sandbox's preview host while it builds and the apps host after, so `proxy.ts` adds `agentPreviewOrigins()` to the CSP `frame-src` and `img-src`.

**Progress.** `/api/agents/runs/[id]/events` streams a run as server-sent events (`event: agent` with the stored event, `event: state` with status, usage and queue place). Each response lasts 25 seconds and the browser's EventSource reconnects with `Last-Event-ID`, which stays inside the function limit.

**Scheduling.** `dispatchQueuedRuns` runs after a run is created, after one finishes and from the ten minute maintenance cron (`maintainAgentRuns`, which also fails overdue runs and frees places). It starts the oldest eligible run: not before its off-peak time, not while the pool's five hour window is over 16%. Queued runs of a member who is no longer active are cancelled instead of started; a member who asked to delete their account keeps queued runs that are never claimed (`memberMayBuild`, the same rule model calls and `claimSlug` follow), and the maintenance pass ends their live runs. A run that stopped reporting is finished, not failed, when the apps Worker's receipt says its version is live (`publishedAlready`). A change to a finished app is bound to the app's address when it is queued (`createRun`, under the owner's lock), and only one may wait or run per app. The queue position counts only sandbox builds that are due, and the places actually held in sandboxes; the proxy's authorize call refuses their next model call at once. The runner is started in the background with an explicit lifetime equal to the run's deadline, because E2B kills a background command after 60 seconds unless told otherwise. A setup command that exits nonzero fails the start, and so does a sandbox where `/proc` is not hidden from other tenants (`hidepid`). A second tenant joins a sandbox only when its first tenant's CPU, memory and process limits were verified to be in effect (`agent_sandboxes.limits_verified`, `verifyTenantLimitsScript`); the joining tenant's own limits are set strictly and verified too, and a run that cannot be limited goes back to the queue with its place in line. Placement locks the sandbox row and rechecks it (active, not expiring, verified, a free slot) before it takes a place, the same lock the last tenant's release takes to close the sandbox. The run token is written to a 0400 file in the tenant's home and read by the tenant's shell, so no command line holds it. If a run is cancelled while its tenant is still being set up, `launch` removes the tenant it just created. `settleRun` is idempotent: a run keeps its tenant place until the provider confirms the tenant is removed, and a sandbox stays `closing` until it is confirmed destroyed, so a failed teardown is retried by the maintenance pass and its place is not handed out meanwhile.

**Remix.** `lib/agents/remix.ts` finds the app behind a visible project (`findRemixSource`: the author's newest finished Ship It or Remix run), starts a remix run with `parent_run_id` set to it and `remix_of_entry_id` set to the original project (`startRemix`; the credit does not depend on the original's run surviving) and, when a run is published as a project (`createEntry` calls `linkRunToEntry`), claims the run for the entry, records the `remixes` row one level deeper (also for a chain of edits made to an unpublished remix, `findRemixRoot`) and notifies the original's author (not for self remixes or blocked pairs). A build that is already posted as a project is refused a second post, and its composer link redirects to the project. Notifications, digests and pushes show an entry only while `entryVisibleToRecipient` holds. `buildRemixTree` and `loadRemixTreePage` feed `components/agents/remix-tree.tsx` (cycle-safe, listing at most `REMIX_TREE_LIMIT` projects and saying when there are more). The composer keeps a project made from a build as its own device draft (`components/composer/draft-storage.ts`). The runner gets the original's source through a read-only `source` token (`signing.ts`) that the member apps Worker accepts only on `GET /_source`; a remix claims a slug of its own when it is created (`claimAppSlug` in `lib/agents/app-slugs.ts`). `/build/remix/[entryId]` is the prompt page.

**Launch Kit.** `lib/github/app.ts` is the GitHub App client, with a development stand-in in `lib/github/fake.ts`. The connect and callback routes use signed state and verify the installation on the member's own account. A callback attaches an installation only while holding the member lock, and never attaches it to an inactive or deletion-pending member. Disconnects, replacements and verified installations that cannot be attached enter `github_revocations`; the maintenance job retries them until GitHub confirms removal or says the installation is gone. The queue stores installation IDs, without member identities. Account erasure waits for any linked installation's removal. An administrator can retry erasure after an outage.

`lib/agents/launch-kit.ts` checks the active connection and public, owned repository before dispatch, before loading the comparison and before opening a pull request. The run remembers GitHub's repository ID, so a new repository with the same name doesn't inherit access. The run page keeps the stored draft available when the current README can't be read; a pull request action requires approval of the current preview. The preview and runner bound the README diff, and the pull request stops if the README links to a GIF the app can't retrieve. The action uses an expiring `agent_runs.pr_url` claim and checks the existing run branch and pull request on retry. The sandbox has a read-only token for one repository, held by the runner only, and an artifact-only token, and no public deploy credential. The token is minted by `readToken`, which first asks GitHub with it whether the repository is still public and shared; the runner asks again right before the clone and the history fetch (`confirmRepositoryPublic`) and stops the run when it is not, because an installation can keep reading a repository after it went private. A default branch that changed while the run waited is read instead; one that changed after the run read the repository sends the run's README nowhere (it came from the old branch's files): the pull request action queues a new run on the new branch (`regenerateOnNewBranch`). The chooser pages through every repository the installation shares, and a chosen repository is checked directly (`getRepo`), not looked up in a list. Portfolio reads commit messages with the same token, after asking GitHub again that the repository is still public and the member's own (`listCommits`), and takes only the newest four updates of each project in SQL. Files live under the run's namespace on the apps Worker; the owner-only app route for images doesn't cache them.

**Portfolio.** `lib/agents/portfolio.ts` is pure (formats and limits, the prompt, `checkAnswer` with every rule a draft must pass, the draft shape and `parsePortfolioJob`); `portfolio-job.ts` runs one job (draft, check, one retry that lists what broke, artifact, done) against injected `complete` and `emit`, so the same code runs in the LLM proxy Worker (`POST /portfolio`, run token, `write_formal` through the same authorize and usage path as chat, events posted signed to the app, the response held open with a newline every five seconds so the invocation lives while its caller listens; the caller is the Netlify background function `netlify/functions/portfolio-background.mts` (a wrapper over `lib/agents/portfolio-relay.ts`), because a server action ends at 60 seconds and the Worker keeps going only about 30 seconds after a hang up) and in development (`fakeDispatch`, which drafts from the sources and feeds `ingestEvents` and `recordRequest`). `portfolio-run.ts` (server) lists the member's entries, `gatherSources` numbers the sources (S1, S2, ...; commits through `GithubClient.listCommits` for public repositories the member owns and linked), and `startPortfolio` creates the run, marks it running at once (no sandbox, so no place in the sandbox queue) unless `poolIsBusy`, in which case it stays queued, and returns `launch` for the action to run in `after()` (it only hands the job to the background function and waits for its 202). `resumeQueuedPortfolios`, called by the maintenance pass, starts queued drafts oldest first once the pool clears, gathering their sources again. Rejected drafts keep the usage of their model calls: the debit happens per call and the failure message says so. The result is one `portfolio` artifact (`portfolio.json`) read back with `parseDraft`; `components/agents/portfolio-results.tsx` draws it and Save as PDF prints only `.pn-print` (rules in `globals.css`). `/build/portfolio` is the start page.

**Build Weekends.** `lib/agents/weekend-rules.ts` is pure (phases from three times, `rankEntries`, `allocateBonuses`, the room size of 4, winner bonuses of 0.5, 0.3 and 0.2 percent of the pool and the 5 percent monthly cap). `weekends.ts` has an administrator schedule weekends that may not overlap (`createWeekend`), members join alone or in a room under an advisory lock so a room holds four (`joinWeekend`, `createRoom`), enter a project they posted since building started (`submitEntry`: one entry per room or solo member, replaced on a new one), and `countVotes` counts existing Signals from non-team members between the start and the end of voting, so there is no separate vote table. Only projects that `visibleEntries` accepts for nobody in particular (not hidden or deleted, author active and not deleting) compete; a viewer's blocks never change the winners, but `loadWeekend` and `loadArchive` take the viewer and apply `visibleEntries` to what they show. Counts are hidden until voting closes. Because a withdrawn Signal is deleted, `setSignal` (withdrawal) and account erasure call `settleBeforeWithdrawal` and `settleBeforeErasure` first, so a closed weekend is settled before any Signal that counted in it can disappear; once settled, the view reads `weekend_awards`. `createWeekend` takes an advisory lock for the schedule around its overlap check and insert, and joins, room creation, leaving, entering removing a weekend, withdrawing an entry, settlement and account erasure take `lockWeekend` (an advisory lock per weekend) before reading rooms or places, and judge the phase by the clock read after the lock. Joins and rooms first take a share lock on the member's row, the order erasure uses, so a member erased while the request waited is refused. Erasure locks every weekend the member has a place, an entry or a Signal in. Rewards go to the month voting closed in (`reserve_grants.period` and the ledger month come from `voting_ends_at`), not the month the job ran. Rosters sh... (line truncated to 2000 chars)

**Deleting a build** (`deleteRun`, `lib/agents/runs.ts`; `deleteRunAction`; `components/agents/delete-run-button.tsx` on the run page and the Build list) is open to the owner for a finished run (done, failed or stopped) and refused while any run involved is going or still holds a sandbox place (the action settles a finished run first). A done app goes whole: every run of the member with the same `app_slug` except Launch Kit, the live files and saved source on the Worker, then the address is freed with the same 30 day hold as account erasure. A failed or stopped run, a Launch Kit run or a Portfolio run goes alone, and the app stays while another run of the member uses its address. Deletion is two steps: first it is *reserved* under the owner's row lock (`agent_runs.deleting_at` on every run involved, after checking none is active or holds a sandbox place), which hides the build from the member and from remixing and stops it from being changed or retried; only then are the Worker files wiped (idempotently, and only for addresses the registry names this member) and the rows and address finalized. A failure in between leaves the reservation, and the member's retry or the maintenance pass (`finishPendingRunDeletions`) completes it, so an app is never wiped while its build can still start again. Events and event batches go; `agent_requests` stay, because the allowance is counted from them, and posted projects stay.

**Account deletion** removes runs, events, per-call rows and the ledger (`eraseAccount`), and the data export lists them. Before it deletes the runs it calls the apps Worker's signed `DELETE /_deploy/<slug>` (`PurgeDeps.deleteApp`, `lib/agents/apps-client.ts`) for every distinct `app_slug` of the member's runs, which removes the app's public files and its saved source. The registry decides which of those the member owns (a historical collision between two members' run rows never takes down the other's app), and a Launch Kit artifact is named from its run id. Once the Worker has deleted them, `releaseAppSlugs` frees the member's `app_slugs` rows (no owner left, held 30 days, then claimable). A failed call rolls the whole erasure back and the maintenance job or administrator retries it. The Worker keeps a tombstone for a deleted slug, so a build still publishing with its deploy token cannot recreate the app, and after GitHub removal is confirmed, but before any account data is erased, the member's unfinished runs are cancelled and each run that holds a sandbox place is released through the provider (`PurgeDeps.settleRun`, which removes its Linux user and files); if that fails the erasure is retried and the run rows, which are the only record of the tenant, stay. The page of a finished run frames the app's permanent address (`lib/agents/preview-url.ts`), not the sandbox preview.

## PWA

The site is an installable app: a manifest, brand icons, a small hand written service worker and an offline page. There is no PWA library and no build step for the worker.

| Piece | Where |
| --- | --- |
| Manifest (`id`, `start_url` `/home`, shortcuts, screenshots) | `app/manifest.ts`, served at `/manifest.webmanifest` |
| Icons: any 192/512, maskable 512, monochrome 512, shortcut icons, all drawn from the Pn stamp | `lib/brand/pwa-icons.tsx`, routes in `app/icons/*.png/` |
| Apple touch icon, favicon | `app/apple-icon.tsx`, `app/icon.tsx` (unchanged) |
| Service worker and its request rules | `public/sw.js`, `public/sw-policy.js` (tested in `lib/pwa/`) |
| Offline page (`/offline.html`, static, own CSP from `next.config.ts`) | `public/offline.html`, `public/offline.js`, `public/offline/` |
| Registration, install prompt capture, update toast | `lib/pwa/`, `components/pwa/` (mounted in `components/providers.tsx`) |

**What is cached.** Only two things, and only in the browser: the offline page and its three files (precached on install), and public, content-hashed build output (`/_next/static/*`, cache first, newest 160 entries) plus our own icons (`/icons/*`, stale while revalidate).

**What is never cached.** The worker does not even intercept it (no `respondWith`, so the browser behaves as if there were no worker): pages and navigations (the network is always asked first, and the offline page appears only when the request itself fails), RSC payloads and prefetches, `/api/*`, server actions and every non-GET request, `/media/*` and `/m/*`, `/_next/image`, anything cross-origin (Clerk, Turnstile, the media host), requests with an `Authorization` header, and any response that is `private`, `no-store`, `Vary: *`, sets a cookie or is not a plain 200. The allowlist lives in `public/sw-policy.js`; add to it only for public, immutable files. **Navigation preload is off** (`public/sw.js` turns it off on activate): with it on, the browser sends each page request early and, for a page the worker leaves alone, sends it again, so a one-time sign-in callback under `/api/verify/*` ran twice. Do not turn it back on. Because nothing personal is stored, signing out needs no cache cleanup.

**Updates.** Browsers re-check `/sw.js` on navigation and when the app returns to the foreground (at most every 30 minutes); the file is served `no-cache`. The first install takes over at once. Later versions wait, the member sees a "Refresh" toast, and pressing it makes the new worker take over and reloads once, so a session is never switched under someone. The precache is named by a hash of the offline files (`PRECACHE_REVISION` in `sw.js`); editing `public/offline*` makes `lib/pwa/sw.test.ts` fail with the value to paste in. Old `pn-*` caches are deleted when a new worker activates.

**Install.** Chromium browsers fire `beforeinstallprompt`, which the page keeps and replays from "Install app" in the account menu and in Settings > Preferences. iPhone and iPad have no such API, so the same places show the Share, then Add to Home Screen steps. Both are hidden when running as the installed app.

**Testing locally.** The worker registers only in production builds (a development server removes any worker left behind on the same origin):

```bash
pnpm seed:dev                                  # once, for sample data
pnpm build && PN_ALLOW_DEV_AUTH=1 pnpm start   # then open http://localhost:3000
```

In DevTools > Application: *Manifest* lists the identity, icons (including maskable) and installability errors; *Service workers* shows the worker, with "Update on reload" and "Offline" checkboxes; *Cache storage* should hold only `pn-precache-*` and `pn-static-v1`. Tick *Offline*, navigate, and the offline page should appear; untick it and press Try again. Check *Network* while signed in: pages, `_rsc` requests and `/api` calls should not show "(ServiceWorker)" as their source.

**Push notifications** (`lib/push`) are on when the three `VAPID_*` variables are set. A member turns them on per browser in Settings > Preferences (`components/push/push-setting.tsx`, `lib/push/client.ts`); iPhone and iPad only allow it in the app added to the Home Screen. The subscription is stored in `push_subscriptions` (endpoint restricted to the known push services, at most 10 devices per member), and is forgotten on sign out. `notify()` writes a `push_outbox` row in the caller's transaction and never sends anything itself; `after()` sends it once the response is done, and the maintenance cron retries what was missed (3 attempts, nothing older than a day). Each attempt re-checks what the in-app list checks (unread, type and actor not muted, no block, entry still visible, recipient active), and the payload is the same sentence and link as the in-app notification. `sw.js` shows it and opens only same-origin links. A 404 or 410 from the push service deletes the device; any other 4xx keeps it and logs, so a VAPID mistake cannot wipe every device. Locally, push needs a production build (`pnpm build && pnpm start`) with keys from `pnpm exec web-push generate-vapid-keys`.

## Background jobs

Two Netlify scheduled functions call routes protected by `CRON_SECRET`:

| Function | Schedule | Route | Does |
| --- | --- | --- | --- |
| `cron-maintenance` | every 10 minutes | `/api/cron/maintenance` | retries held uploads, deletes expired invitations, purges accounts past their grace period, retries GitHub App removals, sends push notifications the after-response sender missed, and (agents on) keeps the builder queue moving (fails overdue runs, frees places, starts queued runs), settles Build Weekends that are due and starts Portfolio drafts that waited for the pool; prunes rate-limit rows. Every step has its own time budget (`STEP_BUDGET_MS`), so a slow one, such as upload moderation, cannot starve the rest; accounts whose purge failed queue behind the others (`users.purge_failed_at`), and Clerk email updates apply only in order (`users.clerk_revision`) |
| `cron-digest` | daily, 14:00 UTC | `/api/cron/digest` | one email digest per member with unread notifications. Recipients are chosen already filtered (active, not deleting their account, a digest due that day) and taken in id order, a page at a time |

Netlify runs scheduled functions only for the published production deploy.

**Email.** Everything goes through `sendMail()` (`lib/mail.ts`) and `lib/nightmail.ts`, which sends from `MAIL_FROM` only. A message that can be retried or re-run carries `idempotencyKey` (record id plus kind of mail: `invite:<id>`, `account-deletion:<user>:<deletion date>`, `digest:<user>:<hash of the notification ids>`), so the provider delivers a retry once; without one, a random key is used. Add a key to any new caller that a cron run or a retry can repeat.

## Security model

- **Startup validation.** In production the server refuses to start with one message listing missing or unsafe configuration (`instrumentation.ts`, `lib/startup.ts`). It never runs during `next build`.
- **Clerk webhook** (`/api/webhooks/clerk`, signature verified) deletes Clerk accounts nobody invited, mirrors a verified email change, and starts account deletion when a Clerk user is deleted.
- **Data export** at `/api/account/export` (JSON, rate limited) and **account deletion** from Settings > Account.
- **Development sign-in** is impossible on a Netlify deploy, with Clerk configured, or with a real `DATABASE_URL` in a production build.

## Search engines

`lib/seo/indexing.ts` decides what may be indexed: the landing page, `/terms`, `/privacy` and `/conduct`, on the production deploy only. Member content is never indexable on any deploy. Three signals carry the decision and a test checks they agree for every path: the robots meta tag (the root layout defaults to noindex, `publicPageMetadata` in `lib/seo/metadata.ts` opts a public page in), the `X-Robots-Tag` header (`next.config.ts`), and `robots.txt` with the sitemap (`app/robots.ts`, `app/sitemap.ts`). A new top-level route fails `lib/seo/indexing.test.ts` until it is classified there. Public pages get a canonical URL on `NEXT_PUBLIC_APP_URL`, Open Graph and Twitter tags; the landing page also carries Organization and WebSite structured data and the search console verification tags.

## Haptics

Light physical feedback for direct user actions, in `lib/haptics/` (logic, no dependency, client only and SSR safe) and `components/haptics/` (provider, `useHaptics`, `useFormHaptics`, the settings section). It never replaces visual or aria feedback, it only adds to it.

**Vocabulary.** Call sites name an intent, never a duration.

| Kind | Use | Android (`navigator.vibrate`, ms) | iOS (switch ticks) |
| --- | --- | --- | --- |
| `selection` | tabs, navigation, radios, checkboxes, menu choices, withdrawing a signal or save | 8 | 1 |
| `tap` | a press with a little weight (sign out, mark all read). Use sparingly | 14 | 1 |
| `success` | an action was committed: signal, save, follow, join, copy, publish, form saved | 10, 50, 18 | 2, spaced |
| `warning` | needs attention, did not fail | 26 | 2, slower |
| `error` | validation or action failure | 28, 60, 28 | 3, quick |
| `heavy` | destructive confirmation (delete, cancel invitation, leave, block) | 40 | 2, close |

**Platform support.**

| Platform | Mechanism | Result |
| --- | --- | --- |
| Android, Chrome and Samsung Internet | Vibration API | Full patterns |
| Android, Firefox | Vibration API, unreliable | Used if the browser provides it |
| iOS and iPadOS 17.4 and later, every browser | Toggling a hidden `<input type="checkbox" switch>` | One fixed light tick (strength is expressed with spacing). Only inside a user gesture. Best effort: Apple has changed this behaviour before |
| Desktop (Chrome defines `navigator.vibrate` but ignores it), older iOS, server rendering | none | Silent no-op, and the setting is hidden |

**Rules the engine enforces** (`lib/haptics/engine.ts`): off when the member turned it off (Settings > Preferences > Haptic feedback, stored per device in `localStorage` under `pn:haptics`, default on), off under `prefers-reduced-motion`, off in a background tab, off before the first user gesture, at most one haptic per 40 ms (a stronger kind may cut in), the same kind not repeated within 100 ms. It never throws and never logs. The hidden iOS switch is created on the first gesture, is `aria-hidden`, `inert`, unfocusable, invisible and out of layout, and is styled through the CSSOM so the CSP is untouched.

**Adding a haptic to an interaction.** Fire it at the moment the action is committed (the optimistic update), not when the network answers, and only from a direct user action (never on load, hover, scroll or from polling).

1. Static feedback: add an attribute to the interactive element, `data-haptic="selection"`. One delegated listener plays it, it works in server components, a disabled control is silent, and nested elements fire once.
2. Conditional or computed feedback: `import { haptic } from "@/lib/haptics"` and call `haptic("success")` in the handler, one line (`haptic(next ? "success" : "selection")`).
3. A form on `useActionState`: `useFormHaptics(state)` plays `success` or `error` for each result.

**Outcomes are automatic.** `HapticsProvider` plays the haptic for every toast (`toast.error` is `error`, `toast.warning` is `warning`, `toast.success` is `success`) and `error` for any inline `role="alert"` that appears within 6 seconds of a click, a submit or Enter (not typing, so live checks stay quiet). A success toast is skipped when a haptic at least as strong as `success` played in the last 2.5 seconds, so an action that gives its own feedback at the moment it commits is never doubled. So do not add a second call next to `toast.error`, `toast.success` or a `Field` error; add the press feedback (`selection`, `heavy` for a destructive confirm) and nothing else. Do not add haptics to hover, focus, dialog open and close, or every `Button`. On iOS only calls made synchronously inside a gesture are reliable, so outcomes that arrive after a network round trip (form results, error toasts) may be silent there while still working on Android.

**Testing.** `pnpm vitest run lib/haptics` covers detection, patterns, gating and rate limiting with a stubbed `navigator` and `matchMedia`. On a phone: open the app on Android Chrome or an iPhone (iOS 17.4 or later, not in Low Power Mode, with the system haptics setting on), then Settings > Preferences should show "Haptic feedback". Give and withdraw a Signal, switch Home tabs, save an entry, submit an empty composer, and cancel an invitation; turn the setting off and confirm silence. In desktop Chrome, DevTools device mode plus a `navigator.vibrate` recorder (`Object.defineProperty(Navigator.prototype, "vibrate", { value: (p) => console.log(p), configurable: true })`, then reload) shows which interaction fires which pattern.

## Pull to refresh

`components/shell/pull-to-refresh.tsx` (mounted in `app/(app)/layout.tsx`, so every signed-in page) lets a touch device pull down from the top of the page to refresh it. It calls `router.refresh()`, which re-renders the current page's server components in place and keeps scroll position and client state. `MoreEntries` drops its extra pages when the first page's cursor changes and after every completed pull to refresh (the cursor stays put when only an older entry was edited or deleted, so it cannot be the only signal), through the small refresh counter in `lib/pull-to-refresh.ts`; a refreshed feed never shows stale rows beneath fresh ones. The arithmetic and the scroll-container check live in `lib/pull-to-refresh.ts` (tested); the component only wires touch events to them, and writes to the DOM directly so a pull causes no renders.

A pull starts only when the page is scrolled to the top, one finger is down, no dialog or menu is open (`body[data-scroll-locked]`), the touch did not start in a text field, a `[role=dialog]` or `[data-no-pull-refresh]` element, or inside a scroller that is itself scrolled down, and the first movement is downward rather than sideways. Haptics: `selection` when the pull passes the point where letting go refreshes, `tap` on release (inside the gesture, so it works on iPhone), `success` when the new page has arrived. The browser's own pull to refresh is turned off while the component is mounted (`overscroll-behavior-y: contain` in `app/globals.css`, plus `preventDefault` on the pulling touch), so a page never refreshes twice. The indicator is decorative and a live region announces "Refreshing" and "Updated".

## Tests

Vitest, with `*.test.ts` files next to the code. Database tests use `createTestDb()` from `test/db.ts`, an in-memory PGlite with all migrations applied. Run a subset with `pnpm vitest run <path>`.
