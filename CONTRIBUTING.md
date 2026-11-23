# Contributing

## Setup

Node 24 and pnpm 11.

```bash
pnpm install
pnpm seed:dev    # demo members, entries and invitation codes
pnpm dev         # http://localhost:3000
```

With no environment variables the app uses an embedded Postgres (`.data/pglite`), a development sign-in and console email, so you can work offline. Only one process can open a PGlite directory at a time: stop `pnpm dev` before running a script against the same `.data/pglite`.

## Workflow

1. Branch from `main` (`feature/...`, `fix/...`) and open a pull request. Netlify builds a deploy preview for each branch; previews are build checks only and do not run the app.
2. Before you push: `pnpm lint`, `pnpm typecheck`, `pnpm test`. CI (`.github/workflows/ci.yml`) runs lint, typecheck (the root and `sandbox/runner`) and the tests in four shards. There is no review bot: review your own changes locally (for example with Claude) before you ask for a merge, and do not add pull request review bots or apps to the repository. Work goes in stacked pull requests when it has layers, and only Arav merges.
3. Merge with a **merge commit**. Production deploys when `main` changes (docs-only changes are skipped), and each deploy costs build credits, so batch changes rather than pushing many small ones.

Commit messages: a short imperative summary, then a body that says why.

## Conventions

- Read [docs/architecture.md](docs/architecture.md) before adding a feature, and [docs/design.md](docs/design.md) before touching UI.
- Domain logic goes in `lib/<area>` as service functions that take a database handle. Authorization belongs there, not in components.
- Expected failures throw `UserError`; server actions return `toResult(...)`.
- Every feature must work with the development sign-in and with Clerk.
- Add dependencies only when clearly needed, and say why in the pull request.

## Database changes

`lib/db/schema.ts` is the source of truth. Change it, then:

```bash
pnpm db:generate    # writes a migration into drizzle/
```

Review the SQL. For things Drizzle cannot express (triggers, data backfills) add the statements to the migration by hand, and keep the `drizzle/meta` snapshot in step. `pnpm db:migrate` applies migrations to the database named by `DATABASE_URL`; tests and local development apply them automatically.

## Tests

Vitest, with `*.test.ts` files next to the code. Database tests use `createTestDb()` from `test/db.ts`. The root run also covers `cloudflare/*` and `sandbox/runner` (install the runner's dependencies first: `pnpm --dir sandbox/runner install --frozen-lockfile`, or its suites are skipped or fail to load). Run one file with `pnpm vitest run lib/invites/service.test.ts`. The Workers build with `npx wrangler deploy --dry-run --outdir /tmp/out` in their folder; the sandbox image is built with `pnpm tsx sandbox/template/build.ts` (`sandbox/template/README.md`). If your machine is short on memory, add `--pool=forks --maxWorkers=1`.

## Working with Clerk locally

The development sign-in is enough for most work. To test real Clerk sign-in, create temporary development keys with no account:

```bash
npx -y clerk@latest init --accountless --framework next --pm pnpm --no-skills -y   # run in a scratch directory
```

Put the two keys in `.env.local` and open `/sign-in`. Addresses containing `+clerk_test` accept the code `424242`. A fresh development instance requires a password, so turn passwords off in its dashboard before testing the invitation flow ([deployment guide](docs/deployment.md#clerk)).
