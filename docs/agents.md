# PN Builder Agents: build spec v1.0

Status: approved by Arav 2026-11-18 6:49 PM CT. For the research behind the model and pool decisions, see the Hark project research log. This file is the source of truth.

## 0. What we're building
Five agents that build things with members, all inside PN's existing look (paper, ink, one cobalt signal, Newsreader titles, hairline rules, 10px corners, Phosphor icons, calm sentence-case copy, no em dashes; see `docs/design.md`).

| Agent | What a member does | What they get |
| --- | --- | --- |
| **Ship It** | Types an idea ("a study timer that roasts you when you check your phone") | A working app at a live link, posted as a Project draft with a real screenshot cover |
| **Remix** | Clicks Remix on any Ship It project, says what to change | Their own fork, live, with credit to the original in a visible remix tree |
| **Build Weekends** | Joins the weekend's theme, alone or as a team in a room | Builds with Ship It during the window; members vote with the Signal; winners get extra usage or invites |
| **Launch Kit** | Points at a GitHub repo they own | A clean README (as a PR), a demo GIF, a screenshot or chart cover, and launch posts for PN, X and LinkedIn |
| **Portfolio** | Picks projects and a target (resume, college-app activities, science-fair abstract) | Drafts in the exact formats and character limits, built only from what their entries and repos show |

Portfolio drafts put the member's note about what the draft is for in the user message with the sources, never the system message, and a Common App draft must describe each chosen project in exactly one line (`checkAnswer`).

Rules carried over from PN: real names, receipts over claims (Portfolio never invents; every line points to an entry or commit), no AI-looking covers (screenshots, GIFs and charts only), no likes or scores (the Signal stays the one reaction), no public lineage.

## 1. Usage: the pool, what members see
- One OpenCode Go plan ($10/mo) is one shared allowance pool. Each member gets **2.25% of the pool per month**, and **10% stays in reserve** (testing, overruns, weekend rewards). That's 40 members per plan, and the code enforces it: base grants for a month add up to at most 90% of the pool, and a member whose first use of a month would pass that gets what is left, possibly nothing.
- Per member weekly cap: half the monthly share (1.125%), matching Go's 50% weekly limit. Platform guard: if the pool's 5-hour window passes 16% (Go's cap is 20%), new runs queue.
- Metering: every Go response reports `opencode.allowance` (the share of the pool that request used). We store it per request and debit the member. No estimates in the ledger: a call whose response carries no allowance (an unreachable provider, a failed call) is stored as unreported and debits nothing.
- **Members never see dollars or model names.** They see:
  - **Usage left** this month as a percent of their own 2.25% (shown as 0 to 100%), with the reset date.
  - **Before a run:** an estimated range ("This build usually uses 3 to 6% of your month"), from our rolling median and p90 per agent and step type. After the run: the exact amount.
  - **Off-peak discount:** builds cost about half outside peak hours. Peak = DeepSeek's 2x windows: 7 to 10 PM CT Sunday to Thursday and midnight to 4 AM CT Monday to Friday (an hour later during daylight time; compute from UTC). Show the member's local time. Non-urgent jobs (Launch Kit, Portfolio, queued builds) offer "Run at off-peak" with the time.
  - **Lifetime tokens** on their profile: one summed number (input + output + cache read + cache write) across all agents, in `type-meta` mono, e.g. "1,284,903 tokens built with". Public on the profile; a member can hide it in Settings.
- Rewards: Build Weekend winners and invite milestones grant extra usage in percent points, taken from the 10% reserve and capped per month.

## 2. Models (OpenCode Go; swappable)
All calls go through `getModel(role)` in `lib/agents/models.ts`. Roles map to provider + model + effort in one config file. Nothing else names a provider.

| Role | Model (Go id) | Effort |
| --- | --- | --- |
| `plan` (Ship It and Remix plan, Build Weekend themes) | `glm-5.3` | high |
| `build` (Ship It, Remix, Launch Kit GIF script, edits) | `deepseek-v4.1-flash` | high |
| `read` (repo and entry gathering for Launch Kit, Portfolio, recaps) | `muse-spark-1.3-contributor` | xhigh |
| `write` (README, launch posts) | `deepseek-v4.1-flash` | high |
| `write_formal` (Portfolio drafts) | `glm-5.3` | high |
| `rescue` (DeepSeek looped, hit the step cap, or failed checks) | `glm-5.3` | high |

- Go client: OpenAI-compatible base `https://opencode.ai/inference/go/openai/v1`, `User-Agent: projectnet-agents/1.0`, `x-opencode-session: <runId>` on every call, max_tokens high (DeepSeek can spend a small budget entirely on reasoning).
- Workspace settings (owner action, Arav): Privacy Regions = Global; "Allow paid endpoints that train on request data" = on. The privacy page must say agent prompts may be used by Meta to train models.
- Fallback chain per role: on 429/5xx, `build` and `write` → `muse-spark-1.3-contributor` xhigh; `read` → `deepseek-v4.1-flash` high; `plan`/`write_formal`/`rescue` → `deepseek-v4.1-flash` max (`lib/agents/models.ts`).
- Calibration: per-run usage estimates in the UI come from real `opencode.allowance` data after week one.

## 3. Architecture
Netlify keeps serving the app. Agent loops never run in Netlify functions. **The first draft of this section had a separate agent worker; section 7a replaced it, and the real shape is in [agents-protocol.md](agents-protocol.md):** the app queues and places runs, the loop runs inside an E2B sandbox, model calls go through the LLM proxy Worker, and finished builds go to the member-apps Worker.

- **Queue:** Postgres (Neon) table `agent_runs`; the scheduler places queued runs under an advisory lock into `agent_sandboxes` places (`lib/agents/scheduler.ts`), and the ten minute cron keeps it moving. No new queue service and no worker service.
- **Harness:** the Pi coding agent SDK (`sandbox/runner`) for Ship It, Remix and Launch Kit's GIF/README steps, inside the sandbox. Portfolio, Launch Kit posts and recaps need no code execution: they call Go through `lib/agents/go-client.ts` inside the LLM proxy Worker.
- **Sandbox:** behind `SandboxProvider` (`create`, `exec`, `writeFiles`, `readFile`, `snapshot`, `fork`, `previewUrl`, `destroy`). First adapter chosen in section 7.
- **Step caps:** Ship It 120 steps / 20 min; edit 40 / 8 min; Remix 80 / 15 min; Launch Kit 60 / 10 min. A loop detector (same tool + same args 3x, or no file change in 15 steps) hands off to `rescue` once, then stops with a clear message.
- **Live progress:** the runner posts events through the proxy and the app writes `agent_events`; the app streams them with SSE (`/api/agents/runs/[id]/events`) on a run page. Same events become the build log.
- **App hosting:** built output (static or Vite/Next export) is uploaded to the Worker and served at `https://<slug>.joinpn.com`, never on `theprojectnet.com` (the app and its cookies), so member code can't touch PN cookies. The slug is a name the member picks before the build starts, unique across members, held for 30 days after a deletion, with an ownership record in `app_slugs` (docs/agents-protocol.md). Server-side member apps are out of scope for v1.
- **Secrets:** the Go key lives only on the LLM proxy Worker; the GitHub App key, the E2B key and the signing secret live only on the Netlify app (docs/operations.md). Members connect GitHub through a PN GitHub App (fine-grained, the repos they pick) for Launch Kit PRs and pushing Ship It code to their account.

## 4. Data (Drizzle, new migration)
- `agent_runs`: id, user_id, agent (`ship_it`|`remix`|`launch_kit`|`portfolio`|`weekend_recap`), parent_run_id, entry_id, remix_of_entry_id (a remix's original project), status (`queued`|`running`|`needs_input`|`done`|`failed`|`cancelled`), prompt, plan (jsonb), sandbox_row_id, tenant_slot, snapshot_id, app_slug, live_url, repo_url, options (Launch Kit and Portfolio inputs), pr_url, title, step_count, usage_pct (numeric 10,6), tokens_in, tokens_out, tokens_cache_read, tokens_cache_write, peak (bool), scheduled_for, error, estimate_low_pct, estimate_high_pct, queued_at, started_at, finished_at.
- `app_slugs`: slug (primary key), user_id, run_id, released_at, created_at. The ownership record of a member app's address; Launch Kit's `lk-` artifact slugs have no row.
- `agent_events`: run_id, seq, kind (`plan`, `step`, `status`, `reasoning`, `tool`, `file`, `log`, `preview`, `screenshot`, `artifact`, `message`, `needs_input`, `done`, `error`; `lib/agents/event-schema.ts`), payload jsonb, created_at.
- `agent_requests`: run_id, model, role, usage_pct, tokens (4 kinds), latency_ms, created_at. One row per Go call (audit + calibration).
- `usage_ledger`: user_id, period (yyyy-mm), granted_pct, used_pct, bonus_pct. Lifetime token total = sum over `agent_requests`; cache it on `users.lifetime_tokens`.
- `remixes`: entry_id, parent_entry_id, depth. Public remix tree shows names only, never invite lineage.
- `build_weekends`: id, theme, brief, starts_at, ends_at, voting_ends_at, rewarded_at; `weekend_rooms`, `weekend_members` (one place per member per weekend, solo or in a room), `weekend_entries` (one per room or solo member), `weekend_awards` (rank, signals, bonus_pct), `reserve_grants` (period, granted_pct: the month's total of reserve handed out, no member ids, kept when accounts are erased). Built as `lib/agents/weekends.ts`.
- `agent_sandboxes` (the E2B sandboxes and how many tenants each holds), `agent_event_batches` (event batches already stored, so a resend changes nothing), `github_installations` (user_id, installation_id, account_login) and `github_revocations` (installation removals still to be confirmed).
Legal: `/privacy` and `/terms` updated in the same PR (agent prompts and code processed by OpenCode, DeepSeek, Zhipu and Meta; Meta may train on them; generated apps are public at the apps domain; the GitHub App's scope), with `LEGAL_UPDATED` bumped.

## 5. Interface
Everything uses existing primitives (`Page`, `Button`, `Field`, `Dialog`, `MemberName`, `VerifiedMark`, `Kbd`, sonner) and tokens. No new hues, no pills, no gradients, no sparkle icons.

- **Nav:** a new "Build" item (Phosphor `HammerIcon`) in `components/shell/nav.tsx`, plus a "Build" group in the command palette. The `/new` composer gets a second tab, "Build it with Ship It".
- **`/build`** (hub): the prompt box first ("What should it do?"), a Usage-left meter beside it (reuse the `slot-meter` pattern: a hairline bar in signal, with the percent in `type-meta`), the off-peak status line ("Off-peak until 7:00 PM. Builds use about half as much."), then your runs as a hairline list (title, status, time, usage). Launch Kit and Portfolio sit below as two plain rows with one sentence each.
- **Run page `/build/[runId]`:** left, the plan as a numbered checklist that ticks as steps finish; right (stacked on mobile), the live preview iframe once it serves, then the build log (collapsible, mono). A message box under it for edits ("make the timer red"). On done: "Publish as a project" opens the existing composer prefilled (title, abstract, links with the live URL and repo, screenshot cover). States: queued (with queue position), running, needs input, failed (plain reason and "Try again", which doesn't charge for the failed part), cancelled.
- **Entry page:** Ship It projects show "Live app" and "Remix" buttons, a "Built with Ship It" meta line, and "Remixed from [entry] by [MemberName]". A "Remixes" section lists forks as a tree (indented hairline rows).
- **Launch Kit `/build/launch-kit`:** pick a connected repo, choose outputs (checkboxes), run. Results: README diff with "Open pull request", the GIF, cover choices (screenshots, a chart if the repo has data), and three post drafts with copy buttons and character counts.
- **Portfolio `/build/portfolio`:** pick entries, pick a format (Common App activity: 150 characters; resume bullets; science-fair abstract: 250 words), get drafts where every claim links to its source entry or commit. Copy or export as PDF.
- **Build Weekends `/build/weekends`:** current theme, countdown in local time, "Join alone" or "Start a team room", entries so far, Signal counts after voting closes. Archive of past weekends with winners.
- **Profile:** "Built with PN" section: Ship It projects and remix count, plus lifetime tokens in mono.
- **Settings > Usage:** this month's percent used, a per-agent breakdown, run history with each run's percent, reset date, peak hours in local time, and the lifetime-token visibility toggle.
- Copy rules apply to every string. Every list has empty, loading (in-page skeleton) and error states. 360 / 768 / 1280 / 1920 px, keyboard, reduced motion, haptics via `data-haptic`.

### 5.1 Agent interface polish (Arav, 2026-11-18 6:53 PM: "a good interface is what addicts people")
Benchmark against the best agent UIs (Claude.ai/Claude Code, Cursor agent, v0, Lovable, Bolt, Codex, Replit Agent, Perplexity). Match their feel in PN's own materials (paper, ink, cobalt, Newsreader, Phosphor), and don't copy their colors. Details that must ship:
- **Thinking state:** a shimmering text sweep over the current status verb ("Planning", "Writing App.tsx", "Installing packages", "Checking the preview"). Use a CSS gradient mask moving left to right in ink-3 → ink → ink-3, 1.6s loop, with a static label under reduced motion. Pair it with a small 3-dot or orbit pulse in signal. Never a generic spinner.
- **Collapsible reasoning:** "Thought for 12s" row with a caret; expanding shows the reasoning summary in ink-2, max 6 lines with fade. Elapsed time ticks live while thinking.
- **Tool calls as compact rows:** an icon per tool (Phosphor: TerminalWindow for bash, FilePlus/PencilSimple for writes/edits, MagnifyingGlass for search/read, Package for installs, Globe for the preview, Camera for screenshots, GitBranch for commits/PRs) + a one-line label + mono detail (file path, command) + duration on the right. While running, the icon gets a subtle pulse. Done shows a check that draws in (stroke-dashoffset, 200ms). Failed shows danger with the error on expand. Consecutive reads group ("Read 6 files").
- **Live code:** file writes stream into a diff view (shiki, +/− gutters in signal-wash/danger-wash), with `+42 −3` counts on the row. A file tree panel marks new/changed files with a dot.
- **Plan checklist:** numbered steps. The active one carries the shimmer, done ones tick with a spring check, and the progress bar sits in a hairline at the top of the run.
- **Streaming text:** tokens fade in per chunk (opacity 0→1, 120ms), with no layout jump. Smooth auto-scroll that pauses when the user scrolls up, plus a "Jump to latest" button.
- **Preview panel:** a browser-chrome frame (URL bar with the live URL, refresh, open-in-new-tab, copy), device toggle (phone/tablet/desktop widths), skeleton shimmer while the dev server boots, and a crossfade when it reloads after an edit. A "Live" dot in signal when the app is deployed.
- **Composer:** autosizing textarea, Cmd/Ctrl+Enter sends (Kbd keycaps), a stop button that replaces send while running, attach screenshot, and suggestion chips (10px corners, not pills) for first prompts ("A habit tracker for my robotics team"). Usage estimate sits under the box in type-meta, with the off-peak note.
- **Usage meter:** animated fill on change and a number that counts up/down (tabular-nums). It turns danger-tinted under 10% left.
- **Completion moment:** on done, a restrained celebration (preview frame scales 0.98→1, a signal-colored ring pulse once, success haptic). Then the "Publish as a project" call to action. No confetti.
- **Micro-interactions:** buttons press to 0.98, hover lifts with border-rule-strong, toasts via sonner, haptics on send/done/fail. Every motion uses `--ease-out-quint`, 160 to 240ms, transform/opacity only, and is off under reduced motion.
- **Run list / history:** each run row shows a tiny live status glyph (pulsing dot while running), title, app favicon or first screenshot thumb, usage %, and relative time.
- **Empty states:** show a real example run (a recorded Ship It replay rendered with the same components), not an illustration.
- **Mobile:** chat-first with a bottom sheet for preview/files, sticky composer above the tab bar.
- Build these as reusable components in `components/agents/` (`thinking-shimmer`, `tool-call-row`, `reasoning-block`, `plan-checklist`, `diff-view`, `preview-frame`, `agent-composer`, `usage-meter`, `run-status-glyph`) with a `/build/_lab` dev-only page that shows every state for review.

## 6. Build order (each a PR with tests; lint, typecheck, vitest green)
1. Foundations: migration, `lib/agents/models.ts` + Go client + metering, usage ledger and caps, `SandboxProvider` + first adapter, worker skeleton with the queue, SSE events, Settings > Usage, profile lifetime tokens, legal updates.
2. Ship It end to end (plan → build → preview → deploy to apps domain → publish as project), edits.
3. Remix (fork from snapshot or repo, remix tree, credit).
4. Launch Kit (GitHub App, README PR, GIF via Playwright in the sandbox, covers, posts).
5. Portfolio (formats, source-linked drafts, PDF).
6. Build Weekends (themes, rooms, voting with the Signal, winners and reserve-funded rewards).
Not in scope: Pro billing (comes after usage data exists), DMs (separate spec), server-side member apps.

## 7a. Revision 2026-11-18 7:00 PM (Arav): no Fly, no credits applications, all free tier
- No separate worker machine. The agent loop (Pi SDK) runs INSIDE each run's E2B sandbox, started as a background process by the app's server action.
- The Go key never enters the sandbox: the sandbox's model client points at a PN LLM proxy (a Cloudflare Worker on the free plan, streaming, so no Netlify timeout) with a short-lived per-run token. The proxy checks the run's budget, forwards to Go, records `opencode.allowance` and tokens, and posts agent events back to PN. Proxy host added to the sandbox egress allowlist.
- E2B Hobby (free, $100 one-time credit) only: max 1 h per session, 10 concurrent sandboxes → queue the rest in Postgres. Sizing 2 vCPU / 4 GB for every sandbox. One sandbox per run was superseded by 7b: runs share a sandbox when all ten are busy.
- Portfolio, posts, themes and recaps (no code execution) run in the Cloudflare Worker too, with no sandbox.
- Member apps: Cloudflare free (R2 + one Worker). Path mode on workers.dev for development; production serves `<slug>.joinpn.com` (decided 2026-11-20).
- No startup-credit applications: PN is separate from 2ALabz.

### 7b. Overflow sharing (Arav, 2026-11-18 7:04 PM)
When all 10 E2B sandboxes are busy (or E2B returns a CPU/RAM/rate limit), a new run joins an existing sandbox instead of queuing:
- Each tenant is two unprivileged Linux users (useradd per run): the controller that runs the runner (home chmod 700, holds the credentials) and the worker that runs project code and the model's commands (owns the working dir; the controller reaches it through a sudo rule for that one user). The template user's sudo rights are stripped. Each tenant also has its own port range, and project code gets an allowlisted env that never holds the run token.
- Per-tenant limits: cgroup or `prlimit`/`systemd-run --scope` with CPU quota and memory max (e.g. 2 GB each), process count cap, and disk quota where possible. A sandbox takes a second tenant only after the limits of its first were verified to be in effect; otherwise the next run waits in the queue.
- Max 2 tenants per sandbox (4 GB RAM), so max 20 concurrent runs. Past that, queue, and the UI says so plainly: a "High load" status on /build and the run page, with the member's queue position and an estimated start time (from the median run length). Queued runs cost nothing until they start, and the member can cancel.
- Only join a sandbox with at least 25 min of its 1 h life left. Snapshot/pause can't be per-tenant, so shared runs skip pause-to-resume edits and rebuild from the repo on the next edit.
- Shared tenants are torn down (userdel -r, kill processes) the moment their run ends.
- Isolation is weaker than separate VMs (shared kernel). Acceptable for the friends test phase. Revisit before opening wider.

## 7. Hosting for agents (original, superseded where 7a differs) (decided 2026-11-18)
- **Sandboxes: E2B** (`e2b` TS SDK). Template: Node 24 (the only Node, in `/usr/bin`), pnpm pinned to the repo's version, npm cache, Playwright + Chromium baked in. Egress allowlist: registry.npmjs.org, github.com, *.github.com, *.githubusercontent.com, codeload.github.com; DNS locked down (E2B leaves 8.8.8.8 open by default, so disable it and list the hosts; with no resolver nothing resolves, so each new sandbox gets the allowed hosts pinned in /etc/hosts, `lib/agents/sandbox/egress.ts`). Pause/resume for edits, a snapshot for Remix forks. Preview via the per-port URL. ~$16.60/mo at 500 × 12 min; $100 signup credit, then apply to E2B for Startups ($20k). Free plan limits: 1 h sessions, 10 concurrent → queue beyond 10.
- **Second adapter: Daytona** is a planned fallback only; **no adapter exists in the code** (the providers are `e2b` and `fake`). Custom egress lists need a $500 top-up.
- **Agent worker: Fly.io** was never built; 7a replaced it (the loop runs in the sandbox, model calls go through the proxy Worker).
- **Member apps: Cloudflare**, on `joinpn.com` (a different registrable domain from the app, decided 2026-11-20). Static builds go to R2 behind one Worker that maps `<slug>.joinpn.com` → files. Workers for Platforms ($25/mo) only once server-side apps are needed.
- Credits to claim: E2B startups, Daytona Startup Grid, Cloudflare for Startups (2ALabz LLC, business email), GitHub Student Pack.
