# The Project Network: product and engineering spec

Status: current (November 2026). This is the design record for what is built; where it and the code disagree, the code is right and this should be fixed. Decisions marked **[DECIDED]** were made by the owners.

---

## 1. Vision

An invite-only social network for people who make things: software, hardware, research, art-adjacent technical work, writing with substance. Every post is about a *project* or *research*. No generic status chatter, no engagement bait, no ads, no algorithmic outrage.

**Scarcity as a feature.** Membership is gated by invitation. Each member holds at most 10 invites for the lifetime of their account. Being on the network signals that someone vouched for you, and the vouching chain is visible and accountable.

### Principles
1. **Work over chatter.** The unit of content is a project or a finding, not a mood.
2. **Quality through accountability.** Invite lineage creates social cost for bringing in bad actors.
3. **Quiet by design.** No public follower counts, no trending, no reposts (signal counts are public by owner decision). Attention is earned by substance.
4. **Living work.** Projects evolve; the timeline of updates is first-class.
5. **Closed and calm.** No federation, no crawling of member content, no ads, no tracking.

### Non-goals (v1)
Federation/ActivityPub, native mobile apps, DMs, video hosting, paid tiers, public (logged-out) content, algorithmic recommendation, third-party API for outside developers, ads.

---

## 2. Users & core jobs

| Persona | Job |
|---|---|
| Builder | Share a project and its progress, get sharp feedback from peers |
| Researcher | Post findings, preprints, notes; discuss with a technical audience |
| Curator/reader | Discover high-quality work, save and follow it |
| Administrator | Seed and steward the community, moderate |

---

## 3. Membership & invitations (core mechanic)

**[DECIDED]**
- Signup requires a valid invite code. No public signup, no waitlist. The public pages are the landing page (no content preview), sign in, the invitation page, and the code of conduct, terms of service and privacy policy.
- Each member has **10 invite slots total, lifetime** (administrators are uncapped, see below). Slot accounting:
  - Issuing an invite reserves a slot.
  - Accepted invite: slot consumed permanently.
  - Expired (14 days if bound to an email, 7 days for an open link) or cancelled unused invitation: slot returned, and the invitation is **deleted** (code, email and note are not kept). Only accepted invitations remain, as lineage.
- Invites are single-use codes, e.g. `PN-7K2M-QX9D`, optionally bound to an email address (bound invites only work for that email, verified at signup). Unbound links are allowed but expire after 7 days.
- **Outreach**: a role an administrator can give an active member (Admin > Members). Outreach members have **unlimited invitations** (no slot cap, enforced in the service layer and the database trigger) because their job is to find people to join. It carries no moderation or admin power, no extra view of anyone's account, and it is never shown publicly. Moderators act on them like any member. **Leaving outreach resets the invitation count** (`users.invite_reset_at`): invitations sent before that stay valid and can still be accepted, but no longer take a slot, so the member gets the ordinary 10 from then on (`extra_slots` grants and penalties are kept, and an administrator can raise the cap by hand with Invite slots).
- **Administrators**: three administrators (members No. 0000, 0001 and 0002), created via CLI seed (`pnpm founders:create`), with **equal, top-level administrator role** (stored as `founder`). Administrators have **unlimited invitations** (no slot cap, enforced in the service layer and the database trigger) plus full admin. Administrators cannot be demoted, suspended or banned through the UI; changing an administrator requires the CLI. An administrator may grant extra slots (`slot_grants`), audited.
- **Invite tree**: every user has `invited_by`. Who invited a member is **never shown publicly**: not on profiles, not in feeds. A member sees their own inviter and invitees; staff and administrators see the whole tree in the admin console.
- **Accountability**: strikes against a member (confirmed severe violation) cascade as a warning to their inviter; a banned member's unaccepted invites are deleted and their inviter loses one slot permanently on a spam/abuse ban (admin discretion, audited). Inviter may be notified a guest was removed.
- **No probation period [DECIDED by owner].** New members can invite immediately after registering. Abuse is contained by invite rate limits, the lineage accountability above, moderation, and optional verification instead.
- **There is no daily limit on invitations.** The only limit is the lifetime cap of 10 (administrators and outreach members have none), so slot accounting alone prevents bulk dumps.

### 3.2 Invite gating with Clerk **[DECIDED]**
- Clerk sign-up is **restricted**: the sign-in/sign-up UI is only reachable from `/join/CODE` after our server validates the code. We create a Clerk **invitation/sign-up ticket** bound to that code (and email if bound), so an account cannot be created by going to Clerk's hosted routes directly.
- Our `users` row is created only by registration (`lib/identity/register.ts`), which requires a matching reserved invite; the Clerk webhook deletes Clerk accounts nobody invited, mirrors a verified email change and starts account deletion when a user is deleted in Clerk (`lib/auth/clerk-webhook.ts`). Defense in depth: every `(app)` request requires an `active` row in our DB, not just a valid Clerk session.
- Google sign-in supplies an email only; the **legal name is entered separately** and verified per §3.1 (Google display name is not trusted as identity).
- Email changes must re-verify through Clerk; bound invites check the verified Clerk email.

### 3.1 Real identity and verification **[DECIDED by owner]**
- **No anonymity.** Every member registers with their official (real) name, shown as their display name. Handles may be nickname-style slugs; they and the member number appear on profiles, while posts and lists show only the name and verified checkmark.
- **Verification is optional and earns a checkmark.** Members are active from the moment they register. Connecting GitHub, ORCID or a domain (DNS TXT or `.well-known` file) shows a verified checkmark beside their name; any combination is allowed and more verifications show more badges. Most members will not own a domain, so GitHub and ORCID are the common routes. Unverified members can do everything a verified one can; the checkmark tells others the name was confirmed.
- The onboarding verify step can be skipped, and verifying is always available later in Settings > Identity.
- **Name consistency check**: the entered name is fuzzy-compared (normalized, diacritic/transliteration-aware, token-order-insensitive) to the name on the verified provider (GitHub profile name, ORCID record name; for domains, name found on the page where available). When a member verifies, a match auto-approves the name. Mismatch or provider has no name -> **name review queue** for an administrator/moderator, never auto-rejected.
- Name changes require re-review; limited to once per 90 days.
- Impersonation of known people/organizations is a bannable offense, reported via the normal flow.

---

## 4. Content model

### 4.1 Entry types
All content is an **Entry** with a `kind`:

| Kind | Purpose | Key fields |
|---|---|---|
| `project` | A living project page | title, summary, status (`idea` `building` `shipped` `paused` `archived`), links (repo/demo/site), tags, cover image, collaborators |
| `update` | Dated progress log attached to a project | parent project, body, media |
| `research` | Findings, preprint, notes | title, abstract, links (DOI/arXiv/PDF), tags, optional PDF upload |
| `ask` | A question/request for help or feedback | title, body, tags, `resolved` flag with accepted answer |
| `note` | Short thought tied to work (≤ 500 chars, requires ≥1 tag) | body, tags |

Project pages show header + chronological updates timeline. Updates also surface in feeds with a reference to the parent.

### 4.2 Body format
Markdown subset (CommonMark + tables, fenced code with syntax highlighting, footnotes, LaTeX via KaTeX). Sanitized server-side (remark/rehype with allowlist). Max 20,000 chars. Images/files via uploads (see §8.4).

### 4.3 Interactions
- **Signal**: single positive reaction (one per user per entry). **Counts are public [DECIDED by owner]**; the list of who signaled is visible to the author, with "also signaled by people you follow" context for readers. Follower counts remain private to the account owner.
- **Comments**: threaded, max depth 3, markdown-lite, editable for 15 min then show "edited", soft-deletable by author/mods.
- **Save**: private bookmarks into optional named **Collections** (collections can be made shareable to members).
- **Follow**: follow members (asymmetric) and follow projects/tags. Follower counts visible only to the account owner.
- **Mention** `@handle`, **cross-link** to other entries via `#entry-url`. Backlinks shown on entries ("Referenced in").
- **Collaborators**: project owner can add members as collaborators who can post updates.
- No reposts, no quote-posts, no DMs. (Discussion happens in comments; email handle optional on profile.)

### 4.4 Feeds
- **Following**: chronological, from followed members/projects/tags.
- **Discover**: transparent, non-personalized ranking: recency weighted by distinct commenters and signals, with a per-author diversity cap. Formula documented in-app.
- **Space pages** (§4.7), **Tag pages**, **Project pages**, **Profile pages**, **Collections**.
- Filters: kind, status, tag. Search is the command palette (Cmd or Ctrl K).

### 4.7 Topic spaces **[DECIDED by owner]**
- Curated **topic spaces** (e.g. Robotics, Biology, Systems, Climate, Art & Code) with their own feeds, descriptions and pinned entries. Spaces are **created by administrators only** in v1 (member proposals via a form to administrators in a later milestone).
- Every entry belongs to **exactly one primary space** (required at publish) and may carry free-form tags. Updates inherit their project's space.
- Members **join** spaces (join affects Following feed and notifications) and may be appointed **space stewards** by administrators (moderation scope limited to that space).
- Spaces are all visible to all members (no private spaces in v1).
- Data: `spaces(id, slug, name, description, created_by, archived_at)`, `space_members(space_id, user_id, role enum(member,steward))`, `entries.space_id`.

### 4.8 Builder agents **[DECIDED by owner, 2026-11-18]**
Five agents build with members: **Ship It** (an idea becomes a live app posted as a project draft with a real screenshot cover), **Remix** (fork a Ship It project with credit), **Launch Kit** (README pull request, demo GIF, cover and launch posts for a repo the member owns), **Portfolio** (drafts in exact formats, every line sourced from entries or commits) and **Build Weekends** (an administrator schedules a theme; members join alone or in a room of up to four, enter one project made during building, and vote with the Signal; the top three teams with a Signal from outside the team get extra usage from the reserve, capped per month). The full product, models, usage rules and interface are in [agents.md](agents.md); the code layout is in [architecture.md](architecture.md#builder-agents).
- **Usage.** One OpenCode Go plan is one shared pool. Each member gets 2.25% of it a month (10% stays in reserve and is never handed out as ordinary allowance: base grants stop at 90% of the pool, and a member who comes after they run out is told this month's usage is given out; weekly cap half the monthly share), measured from Go's own `opencode.allowance` per call. Members see only percent of their own month, never dollars or model names, plus a range before a run and the exact amount after. Builds cost about half off peak.
- **Remix.** Any member who can see a published project made with Ship It or Remix can remix it. The remix is a new run that starts from the original's saved source, gets its own app address and, when posted, a `remixes` row (entry, parent entry, depth) and a notification for the original's author. The original's page shows a Remix button and the tree of remixes below it; a remix shows "Remixed from" with the original's title and author. The tree shows names only. Deleting an account deletes its `remixes` rows; a remix of a deleted project keeps its row.
- **Launch Kit.** A member connects GitHub by installing the PN GitHub App on their own account (organization installs are not supported yet) and shares the repositories they choose. Launch Kit works on one public repository they own at a time (private, forked and archived ones are listed with the reason they cannot be used, because a private repository's code would go to a model maker that may train on it). A run reads the repository in a sandbox with a token that can only read it, held by the runner and never by project code. GitHub is asked again, with that token, whether the repository is still public and shared with the app right before the clone and again before the history is fetched, and the run stops when it is not. It makes a README, a demo GIF (Playwright frames assembled with ffmpeg, only for web apps), cover images (frames, plus a commits per week chart when the history is long enough) and three launch posts (Project Network, X at most 280 characters, LinkedIn). Before reading the current README or opening a pull request, the app checks the connection and the repository's identity, ownership and visibility again. A default branch that changed while the run waited is read instead (nothing was read yet). When it changed after the run read the repository, the README the run wrote, from the old branch's files, is never opened: asking for the pull request queues a new run on the new branch, and the member reviews that run's README first. It shows only the stored draft when the comparison is unavailable. Nothing is written to GitHub until the member approves the current preview; the app then creates a branch, commits the README (and `docs/demo.gif` when the README uses it) and opens the pull request with its own installation token. If the linked GIF is missing, it opens no pull request. Files are kept 30 days. The connection is a `github_installations` row. The installation number stays in `github_revocations` while GitHub removal is pending. The app stops using the connection immediately and retries removal; account erasure waits for confirmation.
- **Portfolio.** A member picks up to five of their own published projects or research entries, a format (Common App activities at 150 characters each, resume bullets at 200, a science fair abstract at 250 words) and optionally what it is for. The app gathers sources (each entry, its latest four updates, and the latest ten commit messages made by the member's own GitHub account in a public repository the entry links to when the member connected GitHub and owns it; the repository is checked to still be public and the member's own right before the commits are read, and the sources are kept under 240 KB, dropping the newest-listed updates and commits last-first before any project) and numbers them. A draft needs no sandbox, so it runs in the LLM proxy Worker on the `write_formal` role (reached through a Netlify background function, because a server action cannot stay open long enough) and starts at once instead of waiting for a sandbox place, except that it waits in the queue while the shared pool is over its five hour limit, like every other run. The model must return lines with source ids; code refuses a line with no known source, a number (in digits, with a magnitude such as 1M, or in words) its sources do not contain, a Common App draft that leaves a chosen project without a description, an over-limit line, dashes, emoji and exclamation marks, tells the model once what broke, and otherwise keeps nothing. The member sees each line with its length against the limit, its sources as links, copy buttons and Save as PDF (print). The draft stays in the run record until the member deletes their account (there is no per-run delete). A draft the checks reject is not kept, but the model calls that made it still count toward the member's usage. Off-peak scheduling is not offered, because a draft uses 1 to 2% of a month.
- **Where code runs.** Each run's loop runs inside its own E2B sandbox as its own Linux user. Project code and the runner share that identity, so project code can access temporary run credentials. Model calls pass through a Cloudflare Worker that holds the Go key; finished apps are served from a separate apps domain, never the app domain.
- **Privacy.** Prompts and code go to the model gateway and the makers behind it, and one of them may train on them. `/privacy` and `/terms` say so. Lifetime tokens built with are public on the profile unless the member hides them. Covers are screenshots, GIFs and charts, never generated images. There are no likes or scores, and lineage stays private.
- Data: `agent_runs`, `agent_events`, `agent_requests`, `usage_ledger`, `agent_sandboxes`, `users.lifetime_tokens`.

### 4.5 Profiles
Handle (unique, 3–24 chars, immutable-ish: change once/90d), display name, avatar, bio (≤ 280), "Currently working on" (linked project), links, location (optional), pronouns (optional), interests/tags. **Verifications** (optional badges): GitHub OAuth, ORCID, domain ownership via DNS/meta tag. Shows the join date, project list and research list. Lineage (who invited whom) is never shown publicly: only the member's own invitations, the invitation ticket and the moderator and administrator views show it.

### 4.6 Notifications
In-app (polled inbox), email digest, and optional web push per device (Settings > Preferences; on iPhone and iPad only in the installed app). Events: mention, comment on your entry, reply to your comment, signal, new follower, collaborator invite, invitee joined, moderation action. Per-event preferences, daily/weekly digest option.

---

## 5. Moderation & trust

- **Code of conduct, terms of service and privacy policy** acknowledged at signup, with a confirmation that the member is at least 13 (`lib/identity/register.ts`, `MIN_AGE`). Each acceptance is stored with a timestamp (`users.coc_accepted_at`, `terms_accepted_at`, `age_confirmed_at`). The documents are the public pages `/terms` and `/privacy` (`app/terms`, `app/privacy`); change `LEGAL_UPDATED` in `lib/legal.ts` when either changes.
- **Reports** on entries/comments/users with reason; queue for mods.
- **Roles**: `member`, `outreach`, `moderator` and `founder` (shown as Administrator) on a member; `steward` is a role within a space. Administrators moderate at launch.
- **Community flagging with auto-hide [DECIDED by owner]**: any active member can flag an entry/comment. When distinct flaggers reach a threshold (default **3**, weighted so flaggers with prior upheld flags count more and flaggers in the author's invite chain/same-IP-hash don't count), the item is **auto-hidden** (collapsed with "hidden pending review") and enters the mod queue. Moderators uphold (stays hidden, strike) or restore (item returns, flag-abuse tracked against flaggers). Auto-hide never applies to administrators' content and never deletes. Flag volume is rate limited (20/day) to block brigading; coordinated false flagging is a sanctionable offense.
- **Actions**: hide content, warn, mute (time-limited), suspend, ban. All logged in `audit_log` with reason and actor (appeals and flags have their own tables). Appeals by email form.
- **Rate limits** (per user, enforced server-side, fixed windows in `lib/rate-limit.ts`): posts 10/day, comments 100/day, follows 100/day, flags 20/day, uploads 40/day, builder runs 40/day, and a few more listed there.
- **Spam heuristics**: link-count limits for new accounts, duplicate-content detection.
- Members can **block** and **mute** other members and tags.

### 5.1 Name & handle screening (no false positives on real names) **[DECIDED]**
Goal: block abusive handles/names without the "Scunthorpe problem" or flagging legitimate odd, non-English or international names.
- **Token-boundary matching only, never raw substring matching.** Names are Unicode-normalized (NFKC), split into tokens; the blocklist is matched against whole tokens and full concatenations, using the `obscenity` library (word-boundary/whitelist logic plus leetspeak handling) with a custom dataset.
- **Allowlist** of common given names/surnames/place names across languages that collide with profanity (e.g. "Dick", "Cockburn", "Hancock", "Fuk", "Lund"). Allowlisted tokens never trigger.
- **Tiered outcome, not binary**: (1) *Severe* (slurs, explicit terms, whole-token hit, no allowlist match) -> rejected for **handles** with a neutral "that handle isn't available"; (2) *Ambiguous* -> accepted into the **review queue** for a human; user sees "under review" and is never accused of using a bad word; (3) *Clean* -> pass.
- **Real names are never auto-rejected on profanity grounds**; at most queued for human review, since the name is already identity-checked against GitHub/ORCID/domain (§3.1).
- **Confusables/impersonation**: Unicode UTS #39 skeleton check stops lookalike handles (`rn` vs `m`, Cyrillic `а`), reserved handles (`admin`, `founder`, `support`, ...), and mixed-script abuse; legitimate single-script non-Latin names are allowed.
- **CI corpus**: a fixture of real international names (Chinese, Arabic, Hebrew, Cyrillic, Indic, Vietnamese, Icelandic, Welsh, Scottish, etc.) must produce zero rejections; a fixture of known evasion patterns must be caught.
- Bio, titles, posts, comments get the same screening as flag-to-review, with hard blocks only for severe categories.

### 5.2 Image & upload safety **[DECIDED]**
All user-uploaded images (avatars, covers, post media) are **quarantined until scanned**:
1. Upload to a private quarantine store; validate magic bytes, dimensions, size; re-encode via sharp (strips EXIF, neutralizes polyglot files).
2. **Moderation scan** via the OpenAI moderation API (`omni-moderation-latest`; categories: sexual, violence/graphic, self-harm, hate, harassment) behind a `ModerationProvider` interface so Hive/Sightengine/AWS Rekognition can be swapped in.
3. **Perceptual-hash match** against a known-bad hash list. For CSAM, integrate a hash-matching service (e.g. Cloudflare CSAM Scanning Tool if Cloudflare/R2 fronts storage, or Thorn Safer/PhotoDNA) before launch; confirmed hits are blocked, evidence-preserved and reported per legal obligations. **Launch blocker.** Implemented with Cloudflare: approved images are served from a Cloudflare-proxied media hostname (signed, expiring URLs) where Cloudflare's CSAM Scanning Tool scans them on first view; upload-time matching can still be added through `HashMatchProvider`. See docs/deployment.md, "Media host and CSAM scanning".
4. Outcomes: above high threshold -> rejected ("this image can't be used"); mid band -> **held for human review** (invisible to others); clean -> promoted to the public store and served via CDN. **Fail closed**: provider errors/timeouts keep the image quarantined and retry.
5. Avatars and covers use the strictest thresholds. Repeated rejections accrue strikes and rate-limit uploads. Moderators see blurred thumbnails with click-to-reveal.
6. OCR screening of text-in-image is a later enhancement.
7. PDFs are not accepted yet (upload purposes are avatar, cover and inline images); a malware scan would come with them.

---

## 6. UX & design direction

- **Tone**: editorial, studious, warm; part lab notebook, part private club. Not Twitter-clone, not Mastodon-clone.
- **Layout**: Left rail (nav + compose), center reading column (max ~680px for reading, wider for project pages), right rail contextual (project metadata, related, invite slot status). Mobile: bottom tab bar, full-screen composer.
- **Visual language**: warm paper background, deep ink text, single signature accent, serif display (e.g. Fraunces/Newsreader) + clean sans body (Inter/Geist) + mono for metadata. Dark mode first-class. Subtle texture and generous whitespace; entries look like index cards/notebook pages with a kind marker.
- **Distinctive details**: invite codes rendered as embossed "tickets"; lineage shown as a small tree glyph; project status as a progress ribbon; "numbered members" (e.g. Member No. 0042) displayed on profiles, reinforcing scarcity.
- **Composer**: type picker first, then kind-specific form; live markdown preview; drag-drop media; autosave drafts.
- **Accessibility**: WCAG 2.2 AA, keyboard navigable, reduced-motion respected, semantic HTML, screen-reader labels, color-contrast checked in both themes.
- **Responsive**: designed for mobile (360), tablet (768), laptop (1280), large desktop (1920).
- **Copy**: calm and precise. No streaks, no gamification, no red notification badges counts beyond a dot.

### Primary screens
Landing/Login, Join (invite redemption), Onboarding (profile, interests, follow suggestions from inviter), Home (Following/Discover), Entry detail, Project page, Compose, Profile, Invites (slots, codes, who joined, lineage), Notifications, Tag, Collections, Settings (account, privacy, notifications, usage, sessions, data export), Moderation console, Admin (users, invites tree, audit log).

---

## 7. Architecture

### 7.1 Stack **[DECIDED]**
| Concern | Choice | Rationale |
|---|---|---|
| Framework | **Next.js 16 (App Router), React 19, TypeScript strict** | Single deployable, RSC for fast reads, server actions for mutations |
| Styling | **Tailwind CSS v4 + shadcn/ui (Radix)** as raw material, custom design tokens | Speed + accessibility, but bespoke look |
| Database | **Neon Postgres (serverless, pooled)** | Relational integrity for invite tree, FTS, JSONB; branching for previews. Use `@neondatabase/serverless` Pool (WebSocket) where transactions are needed |
| ORM / migrations | **Drizzle ORM + drizzle-kit** | Type-safe SQL, plain migrations |
| Dev/test DB | **PGlite** (in-process Postgres) when `DATABASE_URL` absent | Zero-install local dev & fast tests, same dialect |
| Jobs / queues | **Netlify scheduled functions** (`netlify/functions/cron-*.mts`) call the `/api/cron/*` routes (maintenance every 10 minutes, digest daily) + `after()` for immediate work | Serverless functions have no long-running workers |
| Search | **Postgres full-text (tsvector + GIN) + pg_trgm** | Enough for scale; revisit Meilisearch if needed |
| Auth | **Clerk** (passwordless; **no passwords anywhere**): email links and codes and Google sign-in (passkeys need Clerk Pro, so they are off). Sign-up restricted so only a redeemed invite can create an account (see §3.2). Clerk handles sessions/MFA UI; our `users` table is keyed by `clerk_user_id` and synced by signed webhooks | Owner decision; less auth surface to secure |
| Validation | **Zod** at every boundary | Shared types |
| Markdown | `unified` (remark/rehype), `rehype-sanitize`, `shiki`, KaTeX | Safe rich content |
| Object storage | **Netlify Blobs** (site-wide store, strong consistency, no public URLs; every byte streamed through our routes); local disk adapter in dev | Native to the host, nothing to configure |
| Image pipeline | **sharp** inline in the upload route: re-encode, strip EXIF, resize variants, WebP, then moderation scan (§5.2) | Privacy + safety + perf |
| Email | **Resend** through `sendMail()` in `lib/mail.ts` (Amazon SES is being adopted); hand built HTML templates | Transactional + digests |
| Realtime | **Short polling (30s, `/api/notifications/unread`) for notification counts**, refetch on focus; SSE only for builder agent runs | Fits serverless function limits; upgrade to a realtime provider later |
| Rate limiting | Postgres-backed fixed windows (`lib/rate-limit.ts`) | No extra infra initially |
| Observability | Function logs on Netlify; the cron routes answer a JSON summary | |
| Testing | **Vitest** (unit and integration on PGlite, Worker and runner tests) | |
| Tooling | pnpm, ESLint, GitHub Actions CI; reviews are done locally by the author (no review bots) | |
| Deploy | **Netlify** (Next.js via Netlify's OpenNext adapter: functions plus edge middleware) + **Neon**; deploy previews (ideally with Neon branches); scheduled functions for jobs, digests and cleanup; env via Netlify site settings (Functions scope). No Docker required | Owner decision: one flat team price, previews for every collaborator |
| Safety | `obscenity` (names/text), OpenAI moderation (images/text), hash-matching for CSAM | See §5 |
| Verification | GitHub OAuth, ORCID OAuth, domain DNS TXT/meta/`.well-known` check | See §3.1 |

### 7.2 Structure
```
app/            Next.js App Router: public pages (landing, sign-in, join), the authenticated shell in (app)/,
                onboarding, media routes (/media, /m), and api/ (uploads, cron, webhooks, OAuth callbacks)
components/    UI by area: shell, entry, member, invite, auth, verify, moderation, admin, settings
lib/           domain services by area (invites, identity, entries, feed, moderation, notifications, account, ...)
drizzle/       SQL migrations
scripts/       migrate, seed-dev, founders:create, tombstones:prune
netlify/       scheduled functions that call the cron routes, and the Portfolio background function
cloudflare/    the LLM proxy and member-apps Workers
sandbox/       the builder agent runner and the E2B template
test/          shared test helpers
docs/          this spec, architecture, design, deployment, operations, agents
```
Domain logic lives in `lib/<domain>` as pure service functions taking a `db` handle (transactional), consumed by server actions and route handlers. UI never touches the DB directly except via these services (authorization lives in services).

### 7.3 Key architectural rules
- **Authorization in services**, not middleware alone. Middleware only gates "logged in" for `(app)`.
- **Invite redemption and slot issuance run in serializable transactions** with row locks on the issuer's user row to make the 10-slot cap race-free; DB `CHECK`/trigger as a backstop.
- **Every list uses keyset pagination** (cursor = `(created_at, id)`).
- **Idempotent mutations** for signals/follows via unique constraints.
- **Soft delete** with tombstones for entries/comments; hard purge job after 30 days on account deletion.
- **No third-party scripts** and no analytics.
- **Ids**: UUIDv7 for time-sortable keys; public slugs for projects; numeric `member_no` for users.

---

## 8. Data model (Postgres)

```
users(id, member_no serial unique, handle citext unique, email citext unique, email_verified_at,
      clerk_user_id unique, display_name, bio, avatar_key, links jsonb, location, pronouns,
      legal_name, name_review_status enum(auto_ok,pending,approved,rejected),
      role enum(member,outreach,moderator,admin,founder), status enum(active,suspended,banned,deleted) (pending_verification still exists in the enum, unused),
      invited_by -> users, invite_id -> invites, extra_slots int default 0,
      created_at, last_seen_at, deleted_at)
invites(id, code unique, issuer_id -> users, bound_email citext null, status enum(open,redeemed) (expired and revoked remain in the enum but are unused: those invitations are deleted),
        redeemed_by -> users null, created_at, expires_at, redeemed_at, note)
slot_grants(id, user_id, delta, reason, granted_by, created_at)
entries(id, kind enum, author_id, space_id, parent_id null -> entries (updates -> project), slug null unique,
        title, summary, body_md, body_html, status enum null (project status), tags text[],
        links jsonb, cover_key, search tsvector, comment_count, signal_count,
        created_at, updated_at, published_at, deleted_at, hidden_at)
entry_collaborators(entry_id, user_id, role, added_at)
comments(id, entry_id, author_id, parent_id null, depth, body_md, body_html, created_at, edited_at, deleted_at)
signals(entry_id, user_id, created_at, PK(entry_id,user_id))
follows(follower_id, target_type enum(user,entry,tag), target_id/tag, created_at)
collections(id, owner_id, name, visibility enum(private,members), created_at)
collection_items(collection_id, entry_id, added_at)
bookmarks(user_id, entry_id, created_at)
mentions / backlinks(source_type, source_id, target_entry_id)
notifications(id, user_id, type, actor_id, entry_id, comment_id, data jsonb, read_at, created_at)
notification_prefs(user_id, type, in_app bool, email enum(off,instant,daily,weekly))
uploads(id, owner_id, key, mime, bytes, width, height, phash,
        status enum(pending,held,approved,rejected), mod_scores jsonb, reviewed_by, created_at)
name_reviews(id, user_id, submitted_name, provider_name, reason, status, reviewed_by, reviewed_at)
verifications(id, user_id, provider enum(github,orcid,domain), external_id, provider_name, verified_at)
blocks(user_id, blocked_id)  mutes(user_id, target_type, target)
flags(id, user_id, target_type, target_id, reason, detail, ...)  appeals(...)
audit_log(id, actor_id, action, subject, meta jsonb, created_at)
rate_limits(key, window_start, count)
agent_runs(id, user_id, agent enum(ship_it,remix,launch_kit,portfolio,weekend_recap), status, prompt, plan jsonb, sandbox_row_id, tenant_slot, usage_pct, tokens_in/out/cache_read/cache_write, peak, scheduled_for, live_url, repo_url, ...)
agent_events(run_id, seq, kind, payload jsonb, created_at)   agent_requests(run_id, call_id, user_id, model, role, usage_pct, unreported, status, tokens_*, latency_ms)   agent_event_batches(run_id, batch_id)
usage_ledger(user_id, period yyyy-mm, granted_pct, used_pct, bonus_pct)   agent_sandboxes(id, provider, provider_id, status, tenants, expires_at)
```
Indexes: `entries(created_at desc,id)`, `entries(author_id,created_at)`, GIN on `search` and `tags`, trigram on `users.handle/display_name`, `invites(code)`, `invites(issuer_id,status)`, `follows(follower_id)`.

**Invariant**: `count(invites where issuer=U and status in (open,redeemed)) <= 10 + extra_slots(U)`, enforced in-service under lock and by a deferred constraint trigger.

---

## 9. Key flows

**Redeem invite → account**: open `/join/CODE` → code validated (exists, open, unexpired) → the member enters their email, Clerk emails a sign-up link bound to the code → form (handle, **legal name**, code of conduct; handle screened per §5.1) → transactionally create the user (`active`), mark the invite redeemed, set `invited_by`, follow and notify the inviter, queue anything ambiguous for name review → onboarding (optional verification, spaces, a short tour). Verification (§3.1) can happen at any time and only earns the checkmark.

**Issue invite**: Invites page shows slots (used of 10; administrators unlimited), waiting and accepted invitations, create (optional email and note) → service checks active status and slot availability (all under a row lock on the issuer) → code generated (Crockford base32, 8 characters, CSPRNG) → optional email from the system with the inviter's name. Cancelling an invitation deletes it.

**Publish entry**: composer → Zod validate → sanitize/render markdown → persist → extract mentions/tags/backlinks → enqueue notifications and search indexing → fan-out-on-read for feeds (no precomputed timelines at this scale).

**Account deletion/export**: settings → export (a JSON download) / delete (30-day grace, then purge, which also deletes the member's builder apps and the private copy of their source from the apps Worker; the inviter's slot is returned only when the member invited nobody, otherwise it stays spent behind a "Former member" tombstone). An administrator can also delete any member (never an administrator or themselves) from the member page in the console: the same purge runs at once, so GitHub, ORCID and domain connections are released and the sign-in is removed; the "Former member" tombstone stays for the lineage only if they had invited someone; otherwise the row and the invitation they joined with are deleted and the inviter's slot is returned (this stops members farming slots by inviting their own spare emails). A tombstone is removed too once its last invitee is gone.

---

## 10. API surface
Mutations via **server actions** (typed). Read via RSC. Route handlers only for: `GET /api/notifications/unread`, `/api/uploads` (upload and read), `GET /api/account/export`, `GET /api/cron/*` (secured by `CRON_SECRET`), `/api/webhooks/clerk`, `/api/verify/{github,orcid}/{start,callback}`, `/api/github/app/{connect,callback}` and `/api/agents/*` (the builder agents). No public API in v1; internal services structured so a versioned REST/JSON API can be exposed later.

---

## 11. Security & privacy

- No passwords stored or accepted. Authentication delegated to Clerk (passkeys, magic links, Google); we verify Clerk session JWTs server-side on every request and never trust client-supplied identity.
- Sessions are Clerk-managed (device list/revoke via Clerk components); our app re-checks `users.status` on each request so bans/suspensions take effect immediately.
- CSRF: server actions same-origin checks + SameSite cookies; strict CSP (nonce), `frame-ancestors none`, HSTS, Referrer-Policy, Permissions-Policy.
- Output sanitized; user HTML never trusted; uploads validated by magic bytes, size-limited (images 4 MB), served from separate origin/domain, EXIF stripped.
- Login/redeem/invite brute force limits; code enumeration mitigated by uniform responses and timing.
- All content behind auth; only the landing page and the legal pages are indexable (production only), everything else is `noindex` and disallowed in `robots.txt`; no link previews exposing content to logged-out users.
- Data minimization: IPs stored only as an HMAC keyed by `PN_SESSION_SECRET`; no third-party trackers.
- Backups: Neon point-in-time restore; members can export their own data.
- GDPR-style export & erasure supported.

---

## 12. Performance & scale targets
Designed for 1k–50k members (invite cap makes growth organic). p95 page render < 300 ms server; feeds via indexed keyset queries; images lazy-loaded with responsive variants; RSC streaming; cache tag-based revalidation for entry pages. Netlify Functions plus one Neon database suffice for v1; use pooled connections and avoid long transactions.

---

## 13. Quality bar