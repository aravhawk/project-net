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

- `APPS_MODE = "subdomain"` (production, what `wrangler.toml` says): `https://<slug>.joinpn.com/<path>`. Each app gets its own origin, and because `joinpn.com` is a different registrable domain from the app (`theprojectnet.com`), member code can never read or set the app's cookies. Never move the app or sign-in onto `joinpn.com`, and never put anything on `joinpn.com` that relies on cookies.
- `APPS_MODE = "path"` (development): `https://<worker>.<account>.workers.dev/<slug>/<path>`. Free, nothing to set up. Member apps share the workers.dev origin, so one app can read another app's browser storage.

The deploy, source and artifact APIs live on the apex or the workers.dev host in both modes. On an app's own host `/_deploy`, `/_source` and `/_artifact` are not routed, so member code cannot reach them, and nothing under `private/` is ever served.

## Addresses

A slug is a DNS label of 3 to 39 characters of lowercase letters, digits and hyphens. The member picks it before the build starts; the app (not this Worker) makes it unique across members and holds it for 30 days after an app or account is deleted (`app_slugs`, `lib/agents/app-slugs.ts`). It only mints a deploy token for a slug the run's owner holds, so a name alone grants nothing here. This Worker enforces the same rules (`lib/agents/app-slug.ts`, one file for both): it refuses reserved names, a trailing or double hyphen, and the `lk-` prefix, which belongs to Launch Kit artifacts (`/_artifact` accepts only `lk-` slugs, `/_deploy` and app hosts never do).

**Reserved names** are in `RESERVED_SLUGS` (`lib/agents/app-slug.ts`): the Worker's own routes, everything in the `joinpn.com` zone, and the names we may use (`send`, `www`, `media`, `clerk`, `accounts`, `mail`, `em`, `links`, `track`, `ses`, `bounce`, ...). **Any new DNS record in the `joinpn.com` zone must be added to that list, and to the zone list in `lib/agents/app-slug.test.ts`, in the same change.** `send.joinpn.com` is a live CNAME to `send.forge.rmta.net` for mail, so an app named `send` would break mail. The route `*.joinpn.com/*` also catches our proxied hosts (`media`, `www`); for a reserved name the Worker passes the request straight to that host's origin.

A deleted app leaves a tombstone (`deleted/<slug>`) that refuses writes from a stale deploy token. It carries the time of the delete and stops counting after 30 days, the same hold the app puts on the name, so the next owner of the name is not refused.

## Deploy API

`PUT /_deploy/<slug>/<version>/<path>` and `POST /_deploy/<slug>/<version>/commit` take `Authorization: Bearer <deploy token>` for that slug. `DELETE /_deploy/<slug>` takes the signed headers (`x-pn-timestamp`, `x-pn-signature`) over the body `{"slug":"<slug>"}`. Limits: 2 MB per file, 25 MB and 500 files per version. A commit body may add `"source": true`, which makes the commit refuse (`409 source_missing`) unless the source of that version was saved first. The signed delete first writes a tombstone at `deleted/<slug>` (the slug and a time, nothing else; the Worker never removes one, because a delete may have replaced it since it was read, so the `deleted/` lifecycle rule below does, after 31 days, one day past the 30 they count for), then removes the app's files and every saved source of it. A deleted slug answers `410 app_deleted` to uploads, source saves and commits, and a write that lands while the delete runs is removed again, so a build that still holds a deploy token cannot bring the app back. Commits prune only versions that are neither the new one, the one before it, nor the one live when pruning starts; the app's owner's account erasure calls it for each app (`lib/account/deletion.ts`).

`POST /_deploy/<slug>/<version>/receipt` takes the signed headers over `{"slug":"<slug>","version":"<version>"}` and answers `{"published": true}` when that version is the one live now. Runs publish a version named after their run id, so the app uses this as the durable record that a build finished when its final report never reached it (`maintainAgentRuns`). The app also never queues two changes to one app at once (`createRun`), so a later change cannot have replaced the version before the check.

A file under `assets/` is cached for a year, and looked up in the previous version when it is missing, only when its name carries a content hash (`index-DiwrgTda.js`; `isContentAddressed` in `src/serve.ts`). A stable name such as `assets/logo.svg` is cached for a minute and never served from the previous version, so replacing or removing it takes effect at once.

## Source API

The source is kept per version, so the one `live.json` switches an app's files and its source together. `PUT /_source/<slug>/<version>` stages the source of a version that is not live yet: a `.tar.gz` body of at most 5 MB (it must start with the gzip magic bytes), stored at `private/<slug>/<version>/source.tgz`, answered `204` (`409 version_live` for the live version). The runner stages the source after the files and before the commit, so a failed save leaves the live app and its source untouched. `GET /_source/<slug>` answers `200` with `content-type: application/gzip` for the source of the live version, or `404` when it has none. Both take `Authorization: Bearer <deploy token>` whose subject must equal the slug in the URL (`401` for a missing or bad token, `403` for another app's). An edit or remix reads the source of one slug with that slug's token and stages the new source to its own slug with its own token. A deploy never touches `private/` except when a commit prunes the sources of versions it prunes.

## Settings

| Name | Kind | Value |
| --- | --- | --- |
| `AGENT_PROXY_SECRET` | secret | The same value the app and the proxy have. |
| `APPS_MODE` | var | `path` or `subdomain`. |
| `APPS_DOMAIN` | var | The apps domain in subdomain mode: `joinpn.com`. |
| `PN_APP_URL` | var | Origin of the app, used for `frame-ancestors`. |
| `APPS` | R2 binding | Bucket `pn-member-apps`. |

## Deploy

Run these from this directory. R2 asks for a payment method before it can be enabled on an account; the free allowance (10 GB stored, 1 million writes and 10 million reads a month) covers this use.

```bash
npx wrangler login
npx wrangler r2 bucket create pn-member-apps
npx wrangler r2 bucket lifecycle add pn-member-apps expire-artifacts artifacts/ --expire-days 30
npx wrangler r2 bucket lifecycle add pn-member-apps expire-tombstones deleted/ --expire-days 31
npx wrangler deploy
npx wrangler secret put AGENT_PROXY_SECRET
```

`wrangler deploy` prints the Worker address. Give it to the app as `APPS_WORKER_URL`. In path mode, apps then live at `<that address>/<slug>/`.

**Subdomain mode on `joinpn.com`.** The route and the vars are in `wrangler.toml`, so `npx wrangler deploy` applies them (set them there rather than in the dashboard: a dashboard-only var is overwritten by the next deploy). What is left by hand:

1. Cloudflare dashboard, `joinpn.com` > DNS > add a record: type `AAAA`, name `*`, content `100::`, **Proxied**. (The address is a placeholder, never contacted: the Worker answers first.) Existing records (`media`, `www`, the apex, mail) are more specific and keep winning over the wildcard.
2. Deploy: `npx wrangler deploy`. That creates the route `*.joinpn.com/*` and sets `APPS_MODE=subdomain` and `APPS_DOMAIN=joinpn.com`. Doing it in the dashboard instead (Workers & Pages > pn-member-apps > Settings > Domains & Routes, and Variables) works, but then keep `wrangler.toml` the same.
3. Netlify: set `APPS_MODE=subdomain` and `APPS_DOMAIN=joinpn.com` (docs/deployment.md).

TLS comes from Cloudflare's Universal certificate, which covers `*.joinpn.com` one level deep. An address shared while apps were served by path (`https://<worker>.workers.dev/<slug>/...`) answers `308` to `https://<slug>.joinpn.com/...`. The apex does not match `*.joinpn.com`, so it keeps redirecting to the app, and the app keeps deploying through the workers.dev address.

## Develop

`pnpm vitest run cloudflare/member-apps --pool=forks --maxWorkers=1` runs the tests from the repository root. `npx wrangler deploy --dry-run --outdir /tmp/out` builds the bundle without uploading it.
