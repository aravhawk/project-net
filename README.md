# The Project Network

**An invite-only network for people who make things.** Share projects and research under your real name, with people someone vouched for.

![The home feed](docs/screenshots/home-light.png)

## What it is

- **Invitation only.** No public sign-up. Every member holds ten invitations for life (founders and outreach members are uncapped), so everyone who joins carries the name of the person who vouched for them.
- **Real names.** Members use their official name. Connecting GitHub, ORCID or a domain earns a verified checkmark; it is optional, and nobody is turned away without one.
- **Entries, not posts.** Five kinds: projects (with status and updates), research, asks, notes and updates. Markdown with code, math and images.
- **Spaces and signal.** Join topic spaces, follow people, and give one reaction, a *Signal*, that says "this deserves attention". No ads, no algorithmic feed.
- **Builder agents.** Describe an app and an agent builds it and puts it online at its own address (`<name>.joinpn.com`): Ship It, Remix, Launch Kit (a README, demo GIF and covers for a repository you own), Portfolio drafts and Build Weekends. Every member has a monthly share of one pooled model plan. See [docs/agents.md](docs/agents.md).
- **Safety built in.** Name and image screening, flags, reports and appeals, a moderator console, an audit log, and CSAM scanning of approved images through Cloudflare.
- **Your data is yours.** Download everything as JSON, or delete your account with a 30 day grace period. Members must be at least 13, and agree to the [terms of service](app/terms/page.tsx), [privacy policy](app/privacy/page.tsx) and [code of conduct](app/conduct/page.tsx) when they join.
- **Installable.** It installs as an app on phones and desktops, with light haptic feedback on supported phones. Nothing personal is ever cached on the device.

<table>
  <tr>
    <td><img src="docs/screenshots/project.png" alt="A project entry"></td>
    <td><img src="docs/screenshots/profile.png" alt="A member profile"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/spaces.png" alt="Topic spaces"></td>
    <td><img src="docs/screenshots/home-dark.png" alt="The home feed in dark mode"></td>
  </tr>
</table>

## Stack

| Area | Choice |
| --- | --- |
| App | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, shadcn/Radix primitives |
| Data | Postgres through Drizzle ORM: Neon in production, in-process PGlite locally and in tests |
| Auth | Clerk (email links and Google, no passwords), restricted to invitations |
| Media | Netlify Blobs, served through a Cloudflare-proxied hostname for CSAM scanning |
| Email | Resend (Amazon SES is being adopted, see [operations](docs/operations.md)) |
| Builder agents | E2B sandboxes running a Pi based runner, two Cloudflare Workers (LLM proxy, member apps) with R2, OpenCode Go models, a GitHub App for Launch Kit |
| Moderation | OpenAI moderation for images, plus our own name and text screening |
| Hosting | Netlify (functions, edge middleware, scheduled functions) |
| Installable app | Web app manifest and a small hand written service worker, no PWA library |

## Getting started

You need Node 24 and pnpm 11. Nothing else: with no environment variables the app runs on an embedded database, a development sign-in and console email.

```bash
pnpm install
pnpm seed:dev    # administrators, ten members in an invite tree, sample entries
pnpm dev         # http://localhost:3000, sign in at /sign-in
```

The seed prints usable invitation codes, so you can walk through `/join/<code>`, onboarding and verification. Run the checks with:

```bash
pnpm test        # Vitest, in-memory database
pnpm lint
pnpm typecheck
pnpm build
```

Tests also cover `cloudflare/*` and `sandbox/runner`; install the runner's dependencies first (`pnpm --dir sandbox/runner install --frozen-lockfile`, CI does) or its suites are skipped.

To try real Clerk locally, see [Contributing](CONTRIBUTING.md#working-with-clerk-locally).

## Project layout

```
app/          Next.js routes: public pages, the signed-in shell (app/(app)), API routes
components/   UI by area (shell, entry, member, invite, legal, moderation, admin, ...)
lib/          Domain logic by area (invites, identity, entries, feed, moderation, ...)
drizzle/      SQL migrations
scripts/      migrate, seed, founders:create, tombstones:prune
netlify/      Scheduled functions (cron) and the Portfolio background function
cloudflare/   The two Workers: llm-proxy (model gateway) and member-apps (serves built apps from R2)
sandbox/      runner (the agent loop that runs inside a sandbox) and template (the E2B image)
test/         Shared test helpers (in-memory database, fixtures)
docs/         Spec, architecture, design, deployment, operations, agents, screenshots
```

## Documentation

| Document | What it covers |
| --- | --- |
| [Product and engineering spec](docs/SPEC.md) | What the network is and why, as built |
| [Architecture](docs/architecture.md) | Stack facts, shared modules, security model, background jobs |
| [Design language](docs/design.md) | Tokens, type, copy rules and accessibility |
| [Deployment](docs/deployment.md) | Neon, Clerk, Resend, Netlify, Cloudflare, builder agents and the launch checklist |
| [Operations](docs/operations.md) | Live infrastructure, where each secret lives, and the product rules agents must respect |
| [Builder agents](docs/agents.md) and [protocol](docs/agents-protocol.md) | The product design, and the contract between the app, the Workers and the sandbox |
| [Contributing](CONTRIBUTING.md) | Workflow, conventions and testing |
| [`.env.example`](.env.example) | Every environment variable |

## License

Private repository. All rights reserved.
