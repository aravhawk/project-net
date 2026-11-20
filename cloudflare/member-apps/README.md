# Member apps Worker

Serves the static builds that the builder agents deploy, one app per slug, from an R2 bucket. It never sets or reads cookies. The contract is [docs/agents-protocol.md](../../docs/agents-protocol.md); the code is in `src/`.

## Layout in R2

```
apps/<slug>/live.json                  { version, previous?, files, bytes, deployedAt }
apps/<slug>/<version>/<path>           one file of one version
private/<slug>/<version>/source.tgz    the project's source as of that version, for edits and remixes
artifacts/<slug>/<name>                files a Launch Kit run made (demo GIF, covers, chart), kept 30 days
```

A request for `/<path>` reads `live.json` for the version, then the file. A path with no extension and no file falls back to `index.html`. Committing a version rewrites `live.json` in one write, so the switch is atomic, and then deletes versions older than an hour (measured from their newest file) that are neither the new one, the previous one nor the one live when it checks, with their source. A version that is being staged or has just been committed is always younger, so overlapping commits cannot prune each other's files. A missing file under `assets/` is looked up, by its exact path, in the previous version, so pages cached before a deploy keep their hashed files; pages themselves never fall back.

## Serving modes

- `APPS_MODE = "path"`: `https://<worker>.<account>.workers.dev/<slug>/<path>`. Free, nothing to buy. Member apps share the workers.dev origin, so one app can read another app's browser storage. Use subdomain mode before opening this up to members.
- `APPS_MODE = "subdomain"`: `https://<slug>.<APPS_DOMAIN>/<path>`. Each app gets its own origin. It needs a domain on Cloudflare, separate from `theprojectnet.com` and `joinpn.com`.

The deploy, source and artifact APIs live on the apex or the workers.dev host in both modes. On an app's own host `/_deploy`, `/_source` and `/_artifact` are not routed, so member code cannot reach them, and nothing under `private/` is ever served.

## Deploy API

`PUT /_deploy/<slug>/<version>/<path>` and `POST /_deploy/<slug>/<version>/commit` take `Authorization: Bearer <deploy token>` for that slug. `DELETE /_deploy/<slug>` takes the signed headers (`x-pn-timestamp`, `x-pn-signature`) over the body `{"slug":"<slug>"}`. Limits: 2 MB per file, 25 MB and 500 files per version. A commit body may add `"source": true`, which makes the commit refuse (`409 source_missing`) unless the source of that version was saved first. The signed delete first writes a tombstone at `deleted/<slug>` (the slug and a time, nothing else, never removed), then removes the app's files and every saved source of it. A deleted slug answers `410 app_deleted` to uploads, source saves and commits, and a write that lands while the delete runs is removed again, so a build that still holds a deploy token cannot bring the app back. Commits prune only versions that are neither the new one, the one before it, nor the one live when pruning starts; the app's owner's account erasure calls it for each app (`lib/account/deletion.ts`).

## Source API

The source is kept per version, so the one `live.json` switches an app's files and its source together. `PUT /_source/<slug>/<version>` stages the source of a version that is not live yet: a `.tar.gz` body of at most 5 MB (it must start with the gzip magic bytes), stored at `private/<slug>/<version>/source.tgz`, answered `204` (`409 version_live` for the live version). The runner stages the source after the files and before the commit, so a failed save leaves the live app and its source untouched. `GET /_source/<slug>` answers `200` with `content-type: application/gzip` for the source of the live version, or `404` when it has none. Both take `Authorization: Bearer <deploy token>` whose subject must equal the slug in the URL (`401` for a missing or bad token, `403` for another app's). An edit or remix reads the source of one slug with that slug's token and stages the new source to its own slug with its own token. A deploy never touches `private/` except when a commit prunes the sources of versions it prunes.

## Settings

| Name | Kind | Value |
| --- | --- | --- |
| `AGENT_PROXY_SECRET` | secret | The same value the app and the proxy have. |
| `APPS_MODE` | var | `path` or `subdomain`. |
| `APPS_DOMAIN` | var | The apps domain in subdomain mode, for example `pnapps.example`. |
| `PN_APP_URL` | var | Origin of the app, used for `frame-ancestors`. |
| `APPS` | R2 binding | Bucket `pn-member-apps`. |

## Deploy

Run these from this directory. R2 asks for a payment method before it can be enabled on an account; the free allowance (10 GB stored, 1 million writes and 10 million reads a month) covers this use.

```bash
npx wrangler login
npx wrangler r2 bucket create pn-member-apps
npx wrangler r2 bucket lifecycle add pn-member-apps expire-artifacts artifacts/ --expire-days 30
npx wrangler deploy
npx wrangler secret put AGENT_PROXY_SECRET
```

`wrangler deploy` prints the Worker address. Give it to the app as the apps deploy URL. In path mode, apps then live at `<that address>/<slug>/`.

For subdomain mode, add the domain to Cloudflare, edit `wrangler.toml` (set `APPS_MODE = "subdomain"`, `APPS_DOMAIN`, and uncomment the `[[routes]]` block), run `npx wrangler deploy` again, and add a proxied DNS record `*` (an `AAAA` record for `100::` works) so the wildcard reaches the Worker. The apex of the domain does not match `*.<domain>`, so keep deploying through the workers.dev address.

## Develop

`pnpm vitest run cloudflare/member-apps --pool=forks --maxWorkers=1` runs the tests from the repository root. `npx wrangler deploy --dry-run --outdir /tmp/out` builds the bundle without uploading it.
