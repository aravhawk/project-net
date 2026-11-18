# The Project Network

**An invite-only network for people who make things.** Share projects and research under your real name, with people someone vouched for.

![The home feed](docs/screenshots/home-light.png)

## What it is

- **Invitation only.** No public sign-up. Every member holds ten invitations for life (the administrators are uncapped), so everyone who joins carries the name of the person who vouched for them.
- **Real names.** Members use their official name. Connecting GitHub, ORCID or a domain earns a verified checkmark; it is optional, and nobody is turned away without one.
- **Entries, not posts.** Five kinds: projects (with status and updates), research, asks, notes and updates. Markdown with code, math and images.
- **Spaces and signal.** Join topic spaces, follow people, and give one reaction, a *Signal*, that says "this deserves attention". No ads, no algorithmic feed.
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
| Email | Resend |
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

To try real Clerk locally, see [Contributing](CONTRIBUTING.md#working-with-clerk-locally).

## Project layout

```
app/          Next.js routes: public pages, the signed-in shell (app/(app)), API routes
components/   UI by area (shell, entry, member, invite, legal, moderation, admin, ...)
lib/          Domain logic by area (invites, identity, entries, feed, moderation, ...)
drizzle/      SQL migrations
scripts/      migrate, seed, founders:create, tombstones:prune
netlify/      Scheduled functions that call the cron routes
docs/         Spec, architecture, design language, deployment, screenshots
```

## Documentation

| Document | What it covers |
| --- | --- |
| [Product and engineering spec](docs/SPEC.md) | What the network is and why, as built |
| [Architecture](docs/architecture.md) | Stack facts, shared modules, security model, background jobs |
| [Design language](docs/design.md) | Tokens, type, copy rules and accessibility |
| [Deployment](docs/deployment.md) | Neon, Clerk, Resend, Netlify, Cloudflare and the launch checklist |
| [Contributing](CONTRIBUTING.md) | Workflow, conventions and testing |
| [`.env.example`](.env.example) | Every environment variable |

## License

Private repository. All rights reserved.
