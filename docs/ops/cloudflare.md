# Cloudflare: how Arcward is deployed

Owner: task `deploy-pipeline` (issue #29). Design: `docs/design/05-architecture.md`,
`docs/design/08-performance-and-observability.md`. Decisions: `0006-cloudflare-hosting`,
`2026-12-08-rr5-early-skeleton-and-deploy`.

**Short version.** Cloudflare builds and deploys straight from GitHub (Workers Builds).
A merge to `main` deploys production. A push to any other branch builds a Worker Preview
with its own URL, which Cloudflare's GitHub app posts on the pull request. GitHub
Actions deploy nothing and GitHub holds no Cloudflare token or secret.

## What exists

| Thing | Name | Id | Notes |
| --- | --- | --- | --- |
| Account | Paul.kinlan@gmail.com's Account | `6f9efce6584ce03953e7e3d1f1c364cb` | The only account used. |
| Worker | `arcward` | tag `ecd57c7b65874b1e96f991afc19a35eb` | One Worker; production and previews are deployments of it. |
| Production URL | `https://arcward.app` | zone `arcward.app` | Paul registered the domain and attached it to the Worker (2026-12-08). Declared in `wrangler.jsonc` `routes` as a custom domain. `https://arcward.kinlan-test.workers.dev` still serves the same production version. |
| D1, production | `arcward_obs` | `c9f37928-2241-477e-9956-05b918543eb1` | Bound as `OBS_DB` at the top level of `wrangler.jsonc`. |
| D1, previews | `arcward_obs_preview` | `f9347cd7-3ad6-4ebb-adb7-461386e479a4` | Shared by every preview. Bound as `OBS_DB` under `previews`. |
| Analytics Engine | `arcward_obs`, `arcward_obs_preview` | | Created by the first write. Bound as `OBS_AE`. |
| Builds connection | `arcward` to `PaulKinlan/ring-world` (GitHub repo id `1487664091`) | repo connection `7d316e4d-7b2b-4da9-a14c-524d4423e9e2` | Production branch `main`, previews on. |
| Schedules | `*/5 * * * *` and `0 * * * *` on `arcward` | | Production only (`wrangler.jsonc` `triggers`); `scheduled()` in `src/worker.ts` tells them apart by cron. Every 5 minutes: send the timed notifications that are due (`src/push/sender.ts`, design 46). On the hour: clear burnt-out signal fires (#4927). |
| Secret | `PUSH_VAPID_PRIVATE_KEY` on `arcward` | | The Web Push signing key, a P-256 private key as JWK text. Made and set through the Cloudflare connector; never in the repo or in GitHub. Unset: nothing is sent. Replacing it makes every stored push subscription useless (browsers subscribe again). |
| Build token | "wordle-like build token" (reused) | `791f2d5b-0d02-4c88-9153-895fdb6e99e3` | Shared with the `wordle-like` Worker: deleting or rotating it breaks both. Paul chose reuse, see the decision below. |

The ids also live in `apps/collector/wrangler.jsonc` and
`apps/collector/wrangler.preview-migrations.jsonc`, which are the source of truth for
deploys. Database ids are not secrets.

## How a build runs

Workers Builds settings (the same for production and previews except the last command):

- Root directory: `/apps/collector`.
- Build variable `SKIP_DEPENDENCY_INSTALL=1`: Cloudflare's own install would run in
  `apps/collector`, which has no lockfile and uses `workspace:` dependencies.
- Build command: `node scripts/build-for-deploy.mjs`. It runs `pnpm install
  --frozen-lockfile` at the repository root (pnpm comes from Corepack and the root
  `packageManager` field), then `pnpm --filter @arcward/web run --if-present build`.
  If `apps/web/dist/index.html` does not exist afterwards (true until task `app-shell`
  adds the web build), it copies `apps/collector/fixtures/` there, so the Worker always
  has a page to serve.
- Deploy command (production, `main`):
  `npx wrangler d1 migrations apply arcward_obs --remote && npx wrangler deploy`
- Preview command (every other branch):
  `npx wrangler d1 migrations apply OBS_DB --remote -c wrangler.preview-migrations.jsonc && npx wrangler preview`
  (`wrangler d1 migrations apply` reads only top-level databases, so the preview
  database is named at the top level of a second, migrations-only config file.)
- Watch paths: include `*`; exclude `docs/*`, `assets/*`, `demos/*`, `*.md`, `tools/*`, `**/*.test.ts`. A push
  that changes only those starts no build (skipping pure tooling or test-only PRs).
- Build cache: keep the root pnpm store cached across Workers Builds runs when enabled in Cloudflare Workers & Pages build settings so `--frozen-lockfile` avoids re-downloading workspace tarballs on unchanged lockfiles.
- Pull requests from forks are not built.

## Static Asset Routing, `_headers`, and 103 Early Hints (`#5419`)

- `wrangler.jsonc` configures `assets.run_worker_first` with an explicit dynamic/HTML route allowlist (`/`, `/bench/phone/*`, `/r/*`, `/w/*`, `/day/*`, `/_/*`, `/admin`, `/admin/*`, `/mcp`, `/mcp/*`, `/health`, `/__*`, `/*.map`, `/assets/models/*.md`) and `not_found_handling: "none"`.
- Existing static files under `/assets/*`, `/og/*`, PNG app icons, `/icon.svg`, `/manifest.webmanifest`, and `/sw.js` are served directly from Cloudflare Workers Static Assets with zero Worker invocations, while internal artifacts (`/__build-meta.json`, `/__early-hints.json`, `/__sourcemaps__/*`), blocked `.map` URLs, and missing `/assets/*` or `/og/*` paths still hit the Worker and return `404 JSON`.
- `apps/collector/scripts/build-for-deploy.mjs` emits:
  - `apps/web/dist/_headers`: applies `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy` (`same-origin` for app assets/`/sw.js`, `cross-origin` for `/og/*` & PNG icons), `X-Content-Type-Options: nosniff`, immutable/revalidation `Cache-Control`, and RFC 9842 `Use-As-Dictionary` rules for core boot/worker JS and WASM chunks (capped safely under Cloudflare's 100-rule `_headers` limit).
  - `apps/web/dist/__early-hints.json`: lists critical `<link rel="modulepreload">` / stylesheet `/assets/*` URLs parsed from `dist/index.html`; `src/router.ts` caches it per isolate and emits `Link` headers on `/` and `/r/*` HTML responses so Cloudflare dispatches **103 Early Hints** while OG metadata is injected.

What each deployment gets (`wrangler.jsonc`): production has `ENV=prod`, `arcward_obs`
and the `arcward_obs` dataset; previews have `ENV=preview`, `arcward_obs_preview` and the
`arcward_obs_preview` dataset. Previews do not inherit top-level vars or bindings, so
everything they need is repeated under `previews`. Local development and the tests set
`ENV=dev` themselves (`--var ENV:dev` in `dev:fixture`, and `src/test/worker.ts`).
Source maps are uploaded with every version (`upload_source_maps`).

## Finding a branch's preview URL

A branch's preview lives at a stable URL that follows its latest build:

    https://<branch, with / and other symbols turned into ->-arcward.kinlan-test.workers.dev

For example `claude/deploy-pipeline-2942` is
`https://claude-deploy-pipeline-2942-arcward.kinlan-test.workers.dev`. Each build also
has a unique deployment URL, printed at the end of its log. On the pull request, the
check run "Workers Builds: arcward" links to the build, and Cloudflare's app comments
the URL when it posts one. `GET /_/health` on any deployment answers with its `env`
(`preview` or `prod`) and isolation mode.

### Reviewing a workbench-only change

A Worker preview can be healthy and still return **404** for `/wb/render/building.html`.
[Vite registers the workbench routes](../../apps/web/vite.config.ts) only in the dev
server. For a task whose only review surface is a dev workbench, inspect it locally
on the PR commit, as in [the water house review](../log/2026-12-15-building-hamlet-fixture.md).

1. From the repo root, run `pnpm install --frozen-lockfile`, then `pnpm wb render`
   (substitute the package name for other workbenches).
2. Use the printed local origin and keep the task's full path and query. For the
   water house, open `/wb/render/building.html?preset=hamlet&camera=approach&play=0`.
   Check for the Hamlet preset, Approach camera and **Orbit: off**. Wait for the
   parts to load (`visible=43/43` for this view) before capturing.
3. In the PR and log, label the inspection **local Vite**, record the commit, path
   and query, and include the requested captures and measurements. Keep any pending
   real-GPU checks explicit (`needs-gpu-check`).

If the change also affects the deployed game, check that surface separately on
Cloudflare with the relevant flags. A local capture does not verify the deployment.

### Reproducing a report after merge

Treat previews as review links, not archives. Record the PR, **Git commit**
(`commit` in `/_/health`), exact path and query, and the resulting ring URL if
`/` picked a random ring. The deployment hostname prefix is not a Git SHA.
[Cloudflare's Preview limits](https://developers.cloudflare.com/workers/previews/#limits)
are count-based, not a guaranteed number of days: 100 Previews per Worker on
Free or 500 on paid plans, and 100 deployments per Preview. At capacity the
least recently deployed Preview or the oldest deployment in that Preview
is removed, respectively. **Branch deletion can end access much sooner.** If
`auto_delete` is true for the branch in the [Builds API Preview list](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/#list-previews),
deleting the Git branch deletes its Preview. Capture the commit **before merge**:
GitHub recorded branch deletion two seconds after #5750 merged (#5753).

If the page fails, compare `/_/health` and the reported path on that host and
on a current preview. If only the old host returns Cloudflare 1101 even on
health, save the UTC time and Ray ID. **1101 alone does not prove expiration.**
If the current preview also fails, investigate that deployment first.

- Check `arcward` → Previews for the branch and deployment. If present, check
  its bindings and [Observability tab](https://developers.cloudflare.com/workers/previews/test-and-debug/#logs-and-traces)
  for exceptions at the request time. `wrangler tail` does not support Previews;
  browser telemetry cannot diagnose a request that never returned the page.
- If absent, check the PR timeline for branch deletion. If the Git SHA is
  missing from the report, look for the deployment URL in the **Workers Builds:
  arcward** build logs linked from individual commit checks. Don't assume the
  final PR head served the reported URL.

For a client-side repro, fetch the original PR head and verify it matches the
recorded commit before running it locally. For example, from the repo root:

```sh
git fetch origin refs/pull/5601/head
git rev-parse FETCH_HEAD  # expect a3a93e4b4b7e7e4be521165d0985c82b9cfc21e6
git worktree add --detach ../repro-5601 FETCH_HEAD
cd ../repro-5601
pnpm install --frozen-lockfile
pnpm dev
```

Open `/?flags=world-screens` on the printed local origin for #5604. If the
PR advanced, use the recorded commit instead of `FETCH_HEAD`. Local dev does
not reproduce Cloudflare bindings or routing; use a fresh branch preview for
those checks and record its actual commit.

## Seeing browser reports and errors from a preview

Chrome delivers endpoint reports (crash, deprecation, intervention, COOP and COEP
violations) only over HTTPS. Paul decided on 2026-12-08 that local development becomes
plain HTTP and that these reports are tested on branch previews (decision
`2026-12-08-local-dev-over-http`, which supersedes `2026-12-08-local-dev-over-https`
and lands in its own pull request; until it does, `dev:fixture` still serves HTTPS
with a self-signed certificate). Either way, a preview is the place to check them in a
real deployment.

1. Open the branch's preview URL in Chrome and do the thing that should produce the
   report. Every response carries
   `Reporting-Endpoints: default="<that preview's origin>/_/reports"`, so the browser
   posts reports back to the same preview. Chrome batches them: allow a minute or so,
   and keep the tab open (crash reports arrive on the next load).
2. The Worker stores reports in table `reports` of `arcward_obs_preview` (all previews
   share it; the `url` column says which page sent it). Errors and events sent by `obs`
   to `/_/obs` go to tables `errors` and `events` of the same database.
3. Read them through the Cloudflare connector, for example:
   `POST /accounts/{account}/d1/database/f9347cd7-3ad6-4ebb-adb7-461386e479a4/query` with
   `{"sql": "SELECT received_at, type, url, body_json FROM reports ORDER BY received_at DESC LIMIT 20"}`,
   or in the dashboard under D1 > `arcward_obs_preview` > Console. `/_/dev/recent`
   answers only when `ENV=dev`, so it is not available on previews.
4. Previews also write to the Analytics Engine dataset `arcward_obs_preview`, and Worker
   logs are on (Workers & Pages > `arcward` > Observability, filtered by version).

Production (`https://arcward.app`) works the same way with `arcward_obs`.

## Reading a build log

- On the pull request: the Cloudflare check run links to the build, and its comment
  holds the preview URL.
- Dashboard: Workers & Pages > `arcward` > Deployments (production) or Previews.
- Through the Cloudflare connector (any Claude thread):
  `GET /accounts/{account}/builds/workers/{worker tag}/builds` lists builds, newest
  first; `GET /accounts/{account}/builds/builds/{build_uuid}/logs` returns the log
  (page with the `cursor` it returns).

## Rolling back production

Production is whatever version `main` last deployed. To go back quickly:

1. Dashboard: Workers & Pages > `arcward` > Deployments > pick the last good version >
   Rollback. Or locally, signed in: `npx wrangler rollback <version-id>` in
   `apps/collector`.
2. Then revert the bad commit on `main` with a pull request, or the next merge
   redeploys the bad code.

A rollback does not undo D1 migrations (see below).

## Deleting old previews

Each branch has one preview, updated on each preview build. If a preview is
still listed after merge, you can delete it: dashboard > `arcward` > Previews > delete, or
`npx wrangler preview delete --name <branch>` in `apps/collector`, signed in. All
previews share `arcward_obs_preview`, so deleting a preview leaves its rows; to clear
them, run these against `arcward_obs_preview` through the connector
(`POST /accounts/{account}/d1/database/{id}/query`), with `<ms>` a cut-off in
milliseconds since the epoch:

    DELETE FROM reports WHERE received_at < <ms>;
    DELETE FROM events  WHERE received_at < <ms>;
    DELETE FROM errors  WHERE last_seen   < <ms>;

(`errors` groups repeats by fingerprint, so it has `first_seen` and `last_seen`
instead of `received_at`; check `apps/collector/migrations/` for any table added
since.)

## Keep Web Analytics auto-injection off (#5870)

Arcward uses `obs`, not a second beacon outside its opt-out and scrubbing rules
(design 08 and 32). Leave **Web Analytics → Manage site → Disable** selected for
`arcward.app`. The Worker also sends `Cache-Control: no-transform` on HTML to
[prevent automatic injection](https://developers.cloudflare.com/web-analytics/get-started/)
without granting Cloudflare Insights script or network access in CSP. This can
also prevent edge compression of HTML; it does not change JS, Wasm or asset caching.

After deployment, run `node apps/collector/scripts/csp.production.mjs` from the
repo root. It checks real HTML on `/` and `/?telemetry=off`; the local CSP smoke
cannot see a script added after the Worker returns. If the beacon still appears,
check the zone setting above and disable automatic injection, not CSP.

## Isolation headers: enforce or report-only

`ISOLATION_MODE` decides whether the Worker sends `Cross-Origin-Opener-Policy` and
`Cross-Origin-Embedder-Policy` (`enforce`, the default) or their `-Report-Only` forms
(`report-only`). `report-only` turns off `crossOriginIsolated`, and with it
`SharedArrayBuffer`, so the game will not run threaded: use it only to diagnose a
third-party resource that isolation blocks.

To switch, change `vars.ISOLATION_MODE` (production) or `previews.vars.ISOLATION_MODE`
(previews) in `apps/collector/wrangler.jsonc` in a pull request. For a preview of one
branch only, change it on that branch. Changing the variable in the dashboard works too,
but the next deploy from git puts the file's value back.

## If a migration fails half way

The deploy command applies migrations before deploying, and stops if they fail, so the
old Worker version keeps serving the old code against a database that may now be part
way migrated. Wrangler records a file in the `d1_migrations` table only when it
succeeds, so the next build retries the failed file. Do not count on the failed file
having rolled back: check which of its statements took effect before fixing.

1. Read the build log to see which file failed and why.
2. Migrations apply in order and stop at the first failure, so a new repair migration
   after the failed one never runs: the failed file blocks every deploy until it
   succeeds. Then:
   - **The failed file has not applied anywhere** (not in `d1_migrations` of either
     database): fix the file itself in a pull request. Its preview applies it to
     `arcward_obs_preview` first.
   - **It applied somewhere already** (for example on the preview database but not in
     production, because production data differs): do not edit it. Repair the
     production state it depends on by hand through the connector (step 3) so the
     unchanged file succeeds, then re-run the build (`POST
     /accounts/{account}/builds/workers/{worker tag}/builds`, or Retry in the
     dashboard). Later changes go in new migration files.
3. If production data needs a hand fix, run SQL through the connector against
   `arcward_obs`, write down what you ran in the day's log file, and then merge the fix.
4. A migration that drops or rewrites data needs a decision record first.

Preview builds apply migrations from every branch to the one shared preview database,
so a branch with a bad migration can break other branches' previews. Fix it the same
way, and if needed recreate `arcward_obs_preview` (it holds only test data).

## Branches older than the pipeline

A branch whose `apps/collector` predates the merge of task `deploy-pipeline` has no
`scripts/build-for-deploy.mjs`, so its preview build fails at the build command and a
red "Workers Builds: arcward" check appears on its pull request. That check is not the
required `check` and does not block a merge. Merging `main` into the branch fixes it.

## Things that are deliberately absent

No Cloudflare API token or secret in GitHub, no deploy from GitHub Actions, no R2, no Durable Objects (later tasks). Source-map symbolication is task
`sourcemaps`.
