# Build conventions (read before writing code)

Product spec: `docs/SPEC.md` (v1.2 plus the owner decisions at the bottom). This file covers how the code is organized and the rules every contributor follows. Several agents work in parallel in the same checkout, each in its own slice. Stay inside your slice.

## Stack facts
- Next.js 16.4 App Router, React 19.3, TypeScript strict, Tailwind v4, pnpm. **This Next.js differs from older versions**: read `node_modules/next/dist/docs/` for anything you're unsure of. `params`/`searchParams` are Promises. Middleware is `proxy.ts`. Use `LayoutProps<"/route">` / `PageProps<"/route">` global helper types.
- Clerk v7 (`@clerk/nextjs`, Core 3: `<SignedIn>` is gone, use `<Show>`). Clerk is only active when keys exist (`clerkEnabled` in `lib/env.ts`); otherwise **dev auth** (signed cookie identity, `setDevIdentity(email)` in `lib/auth/identity.ts`) is used locally. Every feature must work in both modes.
- DB: Drizzle. `getDb()` from `@/lib/db` (PGlite at `.data/pglite` locally, Neon in prod). Schema: `lib/db/schema.ts` is the single source of truth. **Do not edit schema.ts or generate migrations.** If you truly need a column/table, stop and describe it in your final report.
- Zod 4 (`z.uuid()`, `z.email()` etc.).
- Icons: `@phosphor-icons/react` only (use `@phosphor-icons/react/dist/ssr` in server components, names end in `Icon`, e.g. `CubeIcon`). No lucide, no hand-drawn SVG icons, no emoji.
- Motion: `motion/react`, client leaves only, honor `useReducedMotion()`.
- shadcn primitives in `components/ui` (button, dialog, dropdown-menu, popover, tooltip, sonner, field). Add more with `pnpm dlx shadcn@latest add <name>` only if necessary and then restyle to our tokens.

## Shared modules you should use (do not rewrite)
- `lib/auth/viewer.ts`: `getViewer`, `requireMember` (allows pending verification), `requireActiveMember` (every app page + mutation), `requireStaff`, `requireFounder`, `isStaff`.
- `lib/auth/identity.ts`: identity (Clerk or dev), `getIdentityEmail`, `getIdentityMetadata`, `setDevIdentity`, `clearDevIdentity`.
- `lib/errors.ts`: throw `UserError(message, code)` for expected failures; server actions return `toResult(...)` → `ActionResult`.
- `lib/audit.ts` `audit(db, actorId, action, target, meta)`; `lib/notify.ts` `notify(db, {...})`; `lib/rate-limit.ts` `rateLimit(db, action, userId)`.
- `lib/invites/slots.ts` `getSlotSummary`.
- `lib/members/refs.ts` `loadMemberRefs` / `loadMemberRef` → `MemberRef`.
- `lib/entries/cards.ts` `hydrateEntryCards(db, ids, viewerId)` → `EntryCard[]`; render with `components/entry/entry-row.tsx` (`EntryRow`, `EntryList`).
- `lib/entries/social.ts` + `app/actions/social.ts` + `components/entry/entry-actions.tsx` (SignalButton, BookmarkButton, CommentCount).
- `lib/format.ts` (memberNo, shortTime, relativeTime, longDate, excerpt, labels). `lib/media.ts` `mediaUrl(uploadId, "thumb"?)` (client-safe, login-gated path). Server code that hands out the URL of an APPROVED upload uses `approvedMediaUrl` from `lib/media-sign.ts` (signed Cloudflare media host URL when `MEDIA_BASE_URL` is set, else `mediaUrl`); never for held, pending or rejected uploads.
- UI: `components/shell/page.tsx` (`Page`, `PageHeader`, `RailSection`, `EmptyState`), `components/member/avatar.tsx`, `components/member/member-name.tsx`, `components/entry/kind-mark.tsx` (`KindMark`, `KindIcon`, `ProjectStatusTrack`), `components/ui/field.tsx` (`Field`, `Input`, `Textarea`, `Select`).
- The authenticated shell is `app/(app)/layout.tsx` (rail + mobile tab bar). All member pages live under `app/(app)/`.

## Cross-slice contracts (build to these even if the other side isn't written yet)
- **Uploads** (Trust & Safety slice owns): `POST /api/uploads` multipart `file`, `purpose` (`avatar|cover|inline`) → `{ id, status: "approved"|"held"|"pending"|"rejected", url: string|null }`. Client component `components/upload/image-upload.tsx` exports `ImageUpload` with props `{ purpose: "avatar"|"cover"|"inline"; value: { id: string; url: string | null } | null; onChange: (v: { id: string; url: string | null } | null) => void; label?: string; className?: string }`. Media served at `/media/<uploadId>` (`?v=thumb` for small). For inline images in markdown the composer inserts `![alt](/media/<id>)`.
- **Flagging** (Trust & Safety owns): `components/moderation/flag-button.tsx` exports `FlagButton({ targetType: "entry"|"comment", targetId: string, variant?: "menu-item"|"button" })`. `"menu-item"` renders a `DropdownMenuItem` that opens the flag dialog.
- **Markdown** (Content owns): `lib/markdown.ts` exports `renderMarkdown(md: string): Promise<{ html: string; mentions: string[]; }>` (sanitized HTML; mentions are lowercase handles). Comments and bios may reuse it.
- **Notifications unread** (Discovery owns): `GET /api/notifications/unread` → `{ count: number }` (shell polls it).
- **Screening** (Membership owns): `lib/identity/screening.ts` exports `screenHandle(handle)` → `{ ok: true } | { ok: false; reason: "format"|"reserved"|"unavailable" }` and `screenText(text)` → `{ severity: "clean"|"review"|"severe"; matches: string[] }`. Content/T&S may call `screenText` on titles/bodies (flag-to-review only, block only `severe`).
- **Visibility rule** for any list of entries: `deleted_at is null`, and `hidden_at is null` unless viewer is the author or staff; author `status = 'active'`; exclude authors the viewer blocked or who blocked the viewer (`blocks` table).

## Design language (non-negotiable; this is what makes it not look generated)
- Read `app/globals.css`. Tokens: `paper`, `paper-2`, `paper-3`, `ink`, `ink-2`, `ink-3`, `rule`, `rule-strong`, `signal` (the ONE accent, cobalt), `signal-ink`, `signal-wash`, `danger`, `danger-wash`. Never use raw Tailwind palette colors (`gray-500`, `blue-600`, etc.) or new hues. Dark mode is automatic via tokens; check both.
- Type: sans (Geist) for UI and body; `type-display` (Newsreader serif) **only** for page titles, entry titles, and a few editorial headings; `font-mono` / `type-meta` for metadata (member numbers, timestamps, codes, counts).
- Shape lock: 4px radius everywhere (`rounded-md`), avatars are square stamps. No pills, no `rounded-full` except tiny semantic dots. No shadows except `shadow-paper` on floating surfaces.
- Layout: hairline rules (`border-rule`, `divide-rule`) and whitespace instead of card boxes. Never cards inside cards. The reading column is 44rem max.
- Copy: calm, precise, plain. Sentence case. **Zero em dashes or en dashes in any visible string** (use periods, commas, colons, parentheses). No filler words ("seamless", "elevate", "unleash"), no exclamation marks, no emoji, no "Oops". No visible developer notes or placeholder text.
- Every list needs designed empty, loading (skeletons shaped like content via `loading.tsx` where it helps), and error states. Forms: label above input, hint/error below, inline errors, pending states on submit (`useActionState`/`useFormStatus`), toasts (`sonner`) only for transient confirmation.
- Responsive is mandatory: design for 360px, 768px, 1280px, 1920px. Tap targets ≥ 40px on mobile. Bottom tab bar covers the last 56px on mobile (the `Page` component already pads for it).
- Accessibility: semantic HTML, visible focus, labels for icon buttons (`aria-label`), `aria-current`, `aria-pressed`, keyboard support. Respect reduced motion.

## Verification
- Typecheck with `pnpm tsc --noEmit` (fix errors in your files; ignore errors clearly in another slice's in-progress files). Lint with `pnpm eslint <your paths>`.
- Unit/integration tests: Vitest, `*.test.ts` next to the code, DB tests use `createTestDb()` from `test/db.ts` (in-memory PGlite with migrations). Run `pnpm vitest run <path>`.
- **Do not run `next build` or `next dev`** (shared `.next` dir; the lead runs integration and visual QA). Do not run `drizzle-kit`. Do not `git commit`. Install packages only if essential (`pnpm add <pkg>`), and say so in your report.
- Final report: files created, contracts implemented, anything stubbed or not done, any schema change you need, env vars you introduced.
