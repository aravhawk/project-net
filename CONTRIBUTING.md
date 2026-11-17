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
2. Before you push: `pnpm lint`, `pnpm typecheck`, `pnpm test`.
3. Merge with a **merge commit**. Production deploys when `main` changes (docs-only changes are skipped), and each deploy costs build credits, so batch changes rather than pushing many small ones.

Every push to a non-draft pull request from this repository is reviewed by a Cursor agent (`.github/workflows/pr-review.yml`, code in `.github/pr-review`). It leaves inline comments on changed lines, never posts the same finding twice, and never approves or requests changes. It needs the `CURSOR_API_KEY` repository secret; set the `CURSOR_REVIEW_MODEL` repository variable to change the model (default `composer-2.5`). Its parsing logic is tested by `pnpm test`; the reviewer has its own `package.json` so the app does not install the SDK.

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

Vitest, with `*.test.ts` files next to the code. Database tests use `createTestDb()` from `test/db.ts`. Run one file with `pnpm vitest run lib/invites/service.test.ts`. If your machine is short on memory, add `--pool=forks --maxWorkers=1`.

## Working with Clerk locally

The development sign-in is enough for most work. To test real Clerk sign-in, create temporary development keys with no account:

```bash
npx -y clerk@latest init --accountless --framework next --pm pnpm --no-skills -y   # run in a scratch directory
```

Put the two keys in `.env.local` and open `/sign-in`. Addresses containing `+clerk_test` accept the code `424242`. A fresh development instance requires a password, so turn passwords off in its dashboard before testing the invitation flow ([deployment guide](docs/deployment.md#clerk)).
