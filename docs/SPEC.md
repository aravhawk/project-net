# The Project Network — Product & Engineering Spec

Status: v1.2 (owner decisions applied: Clerk passwordless auth, topic spaces, community flagging, Netlify+Neon hosting, real-name verification, content safety, no probation, public signal counts, two co-founders). Decisions marked **[DECIDED]** are final unless reopened; **[DEFAULT]** are sensible defaults open to change.

---

## 1. Vision

An invite-only social network for people who make things: software, hardware, research, art-adjacent technical work, writing with substance. Every post is about a *project* or *research*. No generic status chatter, no engagement bait, no ads, no algorithmic outrage.

**Scarcity as a feature.** Membership is gated by invitation. Each member holds at most 10 invites for the lifetime of their account. Being on the network signals that someone vouched for you, and the vouching chain is visible and accountable.

### Principles
1. **Work over chatter.** The unit of content is a project or a finding, not a mood.
2. **Quality through accountability.** Invite lineage creates social cost for bringing in bad actors.
3. **Quiet by design.** No public follower counts, no trending, no reposts (signal counts are public by owner decision). Attention is earned by substance.
4. **Living work.** Projects evolve; the timeline of updates is first-class.
5. **Closed and calm.** No federation, no public crawling, no ads, no tracking.

### Non-goals (v1)
Federation/ActivityPub, native mobile apps, DMs, video hosting, paid tiers, public (logged-out) content, algorithmic recommendation, third-party API for outside developers, ads.

---

## 2. Users & core jobs

| Persona | Job |
|---|---|
| Builder | Share a project and its progress, get sharp feedback from peers |
| Researcher | Post findings, preprints, notes; discuss with a technical audience |
| Curator/reader | Discover high-quality work, save and follow it |
| Founder/Admin | Seed and steward the community, moderate |

---

## 3. Membership & invitations (core mechanic)

**[DECIDED]**
- Signup requires a valid invite code. No public signup, no waitlist. The login page is the only public page (plus a minimal landing page with no content preview).
- Each member has **10 invite slots total, lifetime** (founders are uncapped, see below). Slot accounting:
  - Issuing an invite reserves a slot.
  - Accepted invite: slot consumed permanently.
  - Expired (14 days) or revoked unused invite: slot returned.
- Invites are single-use codes, e.g. `PN-7K2M-QX9D`, optionally bound to an email address (bound invites only work for that email, verified at signup). Unbound links are allowed but expire after 7 days.
- **Founders**: three co-founders (members No. 0000, 0001 and 0002), created via CLI seed (`pnpm founder:create`), with **equal, top-level `founder` role**. Founders have **unlimited invitations** (no slot cap and no daily limit, enforced in the service layer and the database trigger) plus full admin. Founders cannot be demoted, suspended or banned through the UI; changing a founder requires the CLI. Admin/founder may grant extra slots (`slot_grants`), audited.
- **Invite tree**: every user has `invited_by`. Profile displays "Invited by @handle". Tree visible to admins; a member sees only their direct inviter and invitees.
- **Accountability**: strikes against a member (confirmed severe violation) cascade as a warning to their inviter; a banned member's unaccepted invites are revoked and their inviter loses one slot permanently on a spam/abuse ban (admin discretion, audited). Inviter may be notified a guest was removed.
- **No probation period [DECIDED by owner].** New members can invite immediately once verified (§3.1). Abuse is contained by invite rate limits, verification, and lineage accountability instead.
- Invite activity is rate limited (max 3 issued per 24h) to prevent bulk dumps.

### 3.2 Invite gating with Clerk **[DECIDED]**
- Clerk sign-up is **restricted**: the sign-in/sign-up UI is only reachable from `/join/CODE` after our server validates the code. We create a Clerk **invitation/sign-up ticket** bound to that code (and email if bound), so an account cannot be created by going to Clerk's hosted routes directly.
- Clerk webhook `user.created` is the only path that creates our `users` row, and it requires a matching reserved invite; unmatched Clerk users are deleted via the Clerk API. Defense in depth: every `(app)` request requires an `active` or `pending_verification` row in our DB, not just a valid Clerk session.
- Google sign-in supplies an email only; the **legal name is entered separately** and verified per §3.1 (Google display name is not trusted as identity).
- Email changes must re-verify through Clerk; bound invites check the verified Clerk email.

### 3.1 Real identity & verification **[DECIDED by owner]**
- **No anonymity.** Every member registers with their official (real) name, shown as their display name. Handles may be nickname-style slugs, but the real name is always displayed beside it.
- **At least one verified credential is required to activate an account**: GitHub, ORCID, or domain ownership (DNS TXT / meta tag / `.well-known` file). Any combination allowed; more verifications show more badges.
- Until one credential is verified the account is `pending_verification`: can see onboarding and invite status only; cannot post, comment or invite.
- **Name consistency check**: the entered name is fuzzy-compared (normalized, diacritic/transliteration-aware, token-order-insensitive) to the name on the verified provider (GitHub profile name, ORCID record name; for domains, name found on the page where available). Match -> auto-approve. Mismatch or provider has no name -> **name review queue** for a founder/moderator, never auto-rejected.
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
- Filters: kind, status, tag. Search (§8.6).

### 4.7 Topic spaces **[DECIDED by owner]**
- Curated **topic spaces** (e.g. Robotics, Biology, Systems, Climate, Art & Code) with their own feeds, descriptions and pinned entries. Spaces are **created by founders only** in v1 (member proposals via a form to founders in a later milestone).
- Every entry belongs to **exactly one primary space** (required at publish) and may carry free-form tags. Updates inherit their project's space.
- Members **join** spaces (join affects Following feed and notifications) and may be appointed **space stewards** by founders (moderation scope limited to that space).
- Spaces are all visible to all members (no private spaces in v1).
- Data: `spaces(id, slug, name, description, created_by, archived_at)`, `space_members(space_id, user_id, role enum(member,steward))`, `entries.space_id`.

### 4.5 Profiles
Handle (unique, 3–24 chars, immutable-ish: change once/90d), display name, avatar, bio (≤ 280), "Currently working on" (linked project), links, location (optional), pronouns (optional), interests/tags. **Verifications** (optional badges): GitHub OAuth, ORCID, domain ownership via DNS/meta tag. Shows lineage ("Invited by"), join date, project list, research list.

### 4.6 Notifications
In-app (polled inbox) and email digest. Events: mention, comment on your entry, reply to your comment, signal, new follower, collaborator invite, invitee joined, moderation action. Per-event preferences, daily/weekly digest option.

---

## 5. Moderation & trust

- **Code of conduct** acknowledged at signup.
- **Reports** on entries/comments/users with reason; queue for mods.
- **Roles**: `member`, `steward` (per space), `moderator`, `admin`, `founder`. Founders moderate at launch.
- **Community flagging with auto-hide [DECIDED by owner]**: any active member can flag an entry/comment. When distinct flaggers reach a threshold (default **3**, weighted so flaggers with prior upheld flags count more and flaggers in the author's invite chain/same-IP-hash don't count), the item is **auto-hidden** (collapsed with "hidden pending review") and enters the mod queue. Moderators uphold (stays hidden, strike) or restore (item returns, flag-abuse tracked against flaggers). Auto-hide never applies to founders' content and never deletes. Flag volume is rate limited (20/day) to block brigading; coordinated false flagging is a sanctionable offense.
- **Actions**: hide content, warn, mute (time-limited), suspend, ban. All logged in `mod_actions` with reason and actor. Appeals by email form.
- **Rate limits** (per user, enforced server-side): posts 10/day, comments 100/day, follows 100/day.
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
3. **Perceptual-hash match** against a known-bad hash list. For CSAM, integrate a hash-matching service (e.g. Cloudflare CSAM Scanning Tool if Cloudflare/R2 fronts storage, or Thorn Safer/PhotoDNA) before launch; confirmed hits are blocked, evidence-preserved and reported per legal obligations. **Launch blocker.** Implemented with Cloudflare: approved images are served from a Cloudflare-proxied media hostname (signed, expiring URLs) where Cloudflare's CSAM Scanning Tool scans them on first view; upload-time matching can still be added through `HashMatchProvider`. See README, "Media host and CSAM scanning (Cloudflare)".
4. Outcomes: above high threshold -> rejected ("this image can't be used"); mid band -> **held for human review** (invisible to others); clean -> promoted to the public store and served via CDN. **Fail closed**: provider errors/timeouts keep the image quarantined and retry.
5. Avatars and covers use the strictest thresholds. Repeated rejections accrue strikes and rate-limit uploads. Moderators see blurred thumbnails with click-to-reveal.
6. OCR screening of text-in-image is a later enhancement.
7. PDFs: malware scan (ClamAV via provider API) and the first-page thumbnail is screened like an image.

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
Landing/Login, Join (invite redemption), Onboarding (profile, interests, follow suggestions from inviter), Home (Following/Discover), Entry detail, Project page, Compose, Profile, Invites (slots, codes, who joined, lineage), Notifications, Search, Collections, Settings (account, privacy, notifications, sessions, data export), Moderation console, Admin (users, invites tree, audit log).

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
| Auth | **Clerk** (passwordless; **no passwords anywhere**): passkeys, email magic links, Google sign-in. Sign-up restricted so only a redeemed invite can create an account (see §3.2). Clerk handles sessions/MFA UI; our `users` table is keyed by `clerk_user_id` and synced by signed webhooks | Owner decision; less auth surface to secure |
| Validation | **Zod** at every boundary | Shared types |
| Markdown | `unified` (remark/rehype), `rehype-sanitize`, `shiki`, KaTeX | Safe rich content |
| Object storage | **Netlify Blobs** (site-wide store, strong consistency, no public URLs; every byte streamed through our routes); local disk adapter in dev | Native to the host, nothing to configure |
| Image pipeline | **sharp** in a job function: re-encode, strip EXIF, resize variants, WebP/AVIF, then moderation scan (§5.2) | Privacy + safety + perf |
| Email | **Resend** (SMTP adapter fallback); React Email templates | Transactional + digests |
| Realtime | **Short polling (30s, conditional requests) for notification counts**, refetch on focus; no SSE/WebSockets on serverless | Fits serverless function limits; upgrade to a realtime provider later |
| Rate limiting | Postgres-backed token bucket behind an interface (Upstash Redis swap-in available) | No extra infra initially |
| Observability | `pino` logs, OpenTelemetry traces, Sentry (optional), health endpoint | |
| Testing | **Vitest** (unit/integration on PGlite), **Playwright** (e2e + visual at 3 breakpoints), axe-core a11y | |
| Tooling | pnpm, ESLint, Prettier, Husky + lint-staged, GitHub Actions CI | |
| Deploy | **Netlify** (Next.js via Netlify's OpenNext adapter: functions plus edge middleware) + **Neon**; deploy previews (ideally with Neon branches); scheduled functions for jobs, digests and cleanup; env via Netlify site settings (Functions scope). No Docker required | Owner decision: one flat team price, previews for every collaborator |
| Safety | `obscenity` (names/text), OpenAI moderation (images/text), hash-matching for CSAM | See §5 |
| Verification | GitHub OAuth, ORCID OAuth, domain DNS TXT/meta/`.well-known` check | See §3.1 |

### 7.2 Structure
```
app/
  (public)/            landing, login, join/[code]
  (app)/               authenticated shell
    home/ e/[id]/ p/[slug]/ @[handle]/ compose/ invites/
    notifications/ search/ collections/ settings/
  (admin)/             moderation + admin console
  api/                 notifications poll, uploads (token/complete), cron/*, health, OAuth callbacks
lib/
  db/ (schema, migrations, client)  auth/  invites/  entries/
  feed/  notifications/  moderation/  storage/  markdown/  mail/  jobs/
components/ (ui primitives, feed, composer, invites, profile)
scripts/ (founder:create, seed, backup, export)
docs/
```
Domain logic lives in `lib/<domain>` as pure service functions taking a `db` handle (transactional), consumed by server actions and route handlers. UI never touches the DB directly except via these services (authorization lives in services).

### 7.3 Key architectural rules
- **Authorization in services**, not middleware alone. Middleware only gates "logged in" for `(app)`.
- **Invite redemption and slot issuance run in serializable transactions** with row locks on the issuer's user row to make the 10-slot cap race-free; DB `CHECK`/trigger as a backstop.
- **Every list uses keyset pagination** (cursor = `(created_at, id)`).
- **Idempotent mutations** for signals/follows via unique constraints.
- **Soft delete** with tombstones for entries/comments; hard purge job after 30 days on account deletion.
- **No third-party scripts**; privacy-respecting first-party analytics only (aggregate, no cookies).
- **Ids**: UUIDv7 for time-sortable keys; public slugs for projects; numeric `member_no` for users.

---

## 8. Data model (Postgres)

```
users(id, member_no serial unique, handle citext unique, email citext unique, email_verified_at,
      clerk_user_id unique, display_name, bio, avatar_key, links jsonb, location, pronouns,
      legal_name, name_review_status enum(auto_ok,pending,approved,rejected),
      role enum(member,moderator,admin,founder), status enum(pending_verification,active,suspended,banned,deleted),
      invited_by -> users, invite_id -> invites, extra_slots int default 0,
      created_at, last_seen_at, deleted_at)
invites(id, code unique, issuer_id -> users, bound_email citext null, status enum(open,redeemed,expired,revoked),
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
        status enum(quarantined,scanning,held,approved,rejected), mod_scores jsonb, reviewed_by, created_at)
name_reviews(id, user_id, submitted_name, provider_name, reason, status, reviewed_by, reviewed_at)
jobs(id, type, payload jsonb, run_at, attempts, locked_at, done_at, error)
verifications(id, user_id, provider enum(github,orcid,domain), external_id, provider_name, verified_at)
blocks(user_id, blocked_id)  mutes(user_id, target_type, target)
reports(id, reporter_id, target_type, target_id, reason, detail, status, created_at, resolved_by, resolved_at)
mod_actions(id, actor_id, target_user_id, target_type, target_id, action, reason, created_at)
audit_log(id, actor_id, action, subject, meta jsonb, created_at)
rate_limits(key, window_start, count)
```
Indexes: `entries(created_at desc,id)`, `entries(author_id,created_at)`, GIN on `search` and `tags`, trigram on `users.handle/display_name`, `invites(code)`, `invites(issuer_id,status)`, `follows(follower_id)`.

**Invariant**: `count(invites where issuer=U and status in (open,redeemed)) <= 10 + extra_slots(U)`, enforced in-service under lock and by a deferred constraint trigger.

---

## 9. Key flows

**Redeem invite → account**: open `/join/CODE` → code validated (exists, open, unexpired, email match if bound) → form (handle, **legal name**, CoC consent; email comes from Clerk; handle screened per §5.1) → transactionally create user (`pending_verification`), mark invite redeemed, set `invited_by`, assign `member_no` → email verification → **connect GitHub / ORCID / domain** (§3.1) → name check → `active` → onboarding (profile, interests, suggested follows starting with inviter) → notify inviter.

**Issue invite**: Invites page shows slots (`used/10`), list of codes with status, create (optional email/note) → service checks active+verified status, rate limit, slot availability → code generated (crockford base32, 8 chars, CSPRNG) → optional email sent from the system with the inviter's name.

**Publish entry**: composer → Zod validate → sanitize/render markdown → persist → extract mentions/tags/backlinks → enqueue notifications and search indexing → fan-out-on-read for feeds (no precomputed timelines at this scale).

**Account deletion/export**: settings → export (JSON + media zip via job) / delete (30-day grace, then purge; invite slot of inviter not returned).

---

## 10. API surface
Mutations via **server actions** (typed). Read via RSC. Route handlers only for: `GET /api/notifications/poll`, `POST /api/uploads/token`, `POST /api/uploads/complete`, `GET /api/cron/*` (secured by `CRON_SECRET`), `GET /api/health`, OAuth callbacks (GitHub/ORCID), email unsubscribe. No public API in v1; internal services structured so a versioned REST/JSON API can be exposed later.

---

## 11. Security & privacy

- No passwords stored or accepted. Authentication delegated to Clerk (passkeys, magic links, Google); we verify Clerk session JWTs server-side on every request and never trust client-supplied identity.
- Sessions are Clerk-managed (device list/revoke via Clerk components); our app re-checks `users.status` on each request so bans/suspensions take effect immediately.
- CSRF: server actions same-origin checks + SameSite cookies; strict CSP (nonce), `frame-ancestors none`, HSTS, Referrer-Policy, Permissions-Policy.
- Output sanitized; user HTML never trusted; uploads validated by magic bytes, size-limited (images 10 MB, PDFs 25 MB), served from separate origin/domain, EXIF stripped.
- Login/redeem/invite brute force limits; code enumeration mitigated by uniform responses and timing.
- All content behind auth; `robots.txt` disallow all, `noindex` headers, no link previews exposing content to logged-out users.
- Data minimization: IPs stored hashed with rotating salt; no third-party trackers.
- Backups: nightly encrypted Postgres dumps + object-storage versioning; restore tested.
- GDPR-style export & erasure supported.

---

## 12. Performance & scale targets
Designed for 1k–50k members (invite cap makes growth organic). p95 page render < 300 ms server; feeds via indexed keyset queries; images lazy-loaded with responsive variants; RSC streaming; cache tag-based revalidation for entry pages. Netlify Functions plus one Neon database suffice for v1; use pooled connections and avoid long transactions.

---

## 13. Quality bar
- Name-screening corpus tests (international names never rejected; evasion patterns caught); moderation provider mocked in upload pipeline tests.
- Unit tests for invite slot logic (including concurrency race test), auth, markdown sanitization, feed ranking.
- Integration tests on PGlite for services.
- Playwright e2e: join → onboard → post → comment → invite; screenshots at 360/768/1280/1920; axe checks.
- CI: typecheck, lint, test, build, migration drift check.
- Definition of done: production build passes, responsive inspected, a11y checks clean, no TODOs in visitor-facing UI.

---

## 14. Milestones

| M | Scope |
|---|---|
| **M0 Foundations** | Repo tooling, design tokens/theme, DB schema + migrations, PGlite dev, auth/session core, founder CLI, CI |
| **M1 Membership** | Invite issue/redeem/revoke/expire, real-name registration, GitHub/ORCID/domain verification, name screening + review queue, onboarding, profile, invites page + lineage, email verify |
| **M2 Content** | Entries (all kinds), markdown pipeline, quarantined uploads + image moderation pipeline, comments, signals, bookmarks/collections, project pages with updates |
| **M3 Discovery** | Follows, Following + Discover feeds, tags, search, notifications (in-app polling + email digests) |
| **M4 Trust & polish** | Reports/mod console, blocks/mutes, admin console + audit, CSAM hash-matching integration (launch blocker), data export/deletion, a11y + visual QA |
| **M5 Launch** | Netlify + Neon production setup, backups (Neon PITR + exports), observability, seeded founding cohort, content guidelines, load check |

---

## 15. Naming/branding
Working name **The Project Network** (short: **PN**). Fully custom branding: wordmark, "Member No." numbering, ticket-style invite codes. No Mastodon/ActivityPub branding or code. Since the build is original (no Mastodon fork), no AGPL obligations apply; choose license for our own code later (default: proprietary).

---

## 16. Open questions
Resolved by owner: name (The Project Network), no probation, public signal counts, all four entry kinds, Netlify + Neon (moved from Vercel), warm-paper editorial look, GitHub/ORCID/domain verification (at least one required), real names mandatory, two equal co-founders, OpenAI moderation, Resend email, topic spaces (founder-curated), fully private content, Clerk with passkeys/magic links/Google (no passwords), community flagging with auto-hide.

Also resolved: domains **theprojectnet.com** (the site) and **joinpn.com** (media host `media.joinpn.com` behind Cloudflare, email sender, and a redirect to the site), launch spaces **Software & Systems, AI & Machine Learning, Hardware & Robotics, Science & Research**, auto-hide flag threshold **3**, founders seeded from env vars (`FOUNDER_1_EMAIL/NAME`, `FOUNDER_2_EMAIL/NAME`).

Still open: none blocking M0. Brand display name stays "The Project Network".
