---
id: deploy-pipeline
title: "Cloudflare deploys from git: production from main, a preview per branch"
milestone: M1
wave: 2
package: apps/collector (Wrangler config) and docs/ops
owns:
  - apps/collector/wrangler.jsonc
  - apps/collector/scripts/build-for-deploy.mjs
  - docs/ops/cloudflare.md
depends_on: [collector, repo-scaffold]
critical_path: true
size: S
design: [05-architecture.md, 08-performance-and-observability.md]
---

## Goal

Every push to a branch gets a working preview URL with observability on, and every
merge to `main` deploys production, with no secrets in GitHub. Cloudflare builds and
deploys from the repository itself (Workers Builds), and the one-time set-up is done
through the Cloudflare connector (Paul, 2026-12-08: "We don't need Cloudflare token.
You have mcp. Workers can be set up to build and deploy in Cloudflare from git push").

Checked on 2026-12-08 through the connector: Cloudflare's GitHub app can already read
`PaulKinlan/ring-world` and detects `apps/collector/wrangler.jsonc` (Worker `arcward`),
so no dashboard step by Paul is expected. If connecting the repository is refused, the
one step for Paul is to add this repository to the Cloudflare GitHub app at
https://github.com/settings/installations, and nothing else.

## Consumes

The Worker in `apps/collector` (entry `src/worker.ts`, migrations in `migrations/`);
the Cloudflare connector (API calls under `/accounts/{id}/builds/...`, D1 and Workers);
Wrangler 4.171 from the workspace (Worker Previews need 4.135 or later).

## Produces

- **Resources, created through the connector** in Paul's account only: D1 databases
  `arcward_obs` and `arcward_obs_preview`; the Analytics Engine datasets are created
  on first write. Their ids go into `wrangler.jsonc`.
- **`wrangler.jsonc` reshaped for Worker Previews:** the top level is production
  (`ENV=prod`, `arcward_obs`); a `previews` block binds `arcward_obs_preview`, the
  preview dataset and `ENV=preview`; `preview_urls: true`; `upload_source_maps: true`.
  The `env.preview` and `env.production` blocks go away (one Worker, not three), and
  local development keeps `ENV=dev` through `.dev.vars` or the dev script.
- **Workers Builds connection** for Worker `arcward` (create the Worker with a first
  deploy of the collector and its fixture page, then `POST builds/workers` with the
  repository, branch `main`, previews enabled):
  - root directory `/apps/collector`;
  - build command `node scripts/build-for-deploy.mjs`, a small script owned by this
    task: it runs `pnpm --filter @arcward/web run --if-present build`, and if
    `apps/web/dist/index.html` does not exist afterwards (true until `app-shell` adds
    the web app's build script) it copies the collector's `fixtures/` page there. So
    the pipeline works from day one without touching `apps/web`, and switches to the
    real page by itself when `app-shell` merges;
  - deploy command
    `npx wrangler d1 migrations apply arcward_obs --remote && npx wrangler deploy`;
  - preview command
    `npx wrangler d1 migrations apply arcward_obs_preview --remote && npx wrangler preview`;
  - build watch paths exclude `docs/**`, `assets/**`, `demos/**` and `*.md`, so
    documentation pull requests do not spend build minutes.
  Cloudflare's GitHub app posts the preview URL on each pull request. Pull requests
  from forks are not built, which is what we want on a public repository.
- **`docs/ops/cloudflare.md`:** what exists and its ids, how to read a build log, how
  to roll back (`wrangler rollback` or the dashboard), how to delete old previews, how
  to switch the isolation headers between report-only and enforce, and what to do if
  a migration fails half way.

## Steps

1. Through the connector: confirm the account, create the two databases, read back
   their ids. Create nothing in any other account and touch no existing Worker.
2. Reshape `wrangler.jsonc`; check `wrangler deploy --dry-run` and
   `wrangler preview --dry-run` (or the nearest equivalent) locally.
3. Connect Workers Builds; push the branch and read the build log through the
   connector until the preview is live.
4. Verify on the preview URL, then on production after merge (see below).

## Definition of done

A pull request shows a preview link from Cloudflare; opening it gives
`crossOriginIsolated === true` and the isolation and Reporting-Endpoints headers; an
error thrown on purpose appears in `arcward_obs_preview` and not in `arcward_obs`;
after merge the same holds in production; a docs-only push starts no build; no
Cloudflare secret exists in GitHub.

## Out of scope

Custom domain, R2 assets, Durable Objects (later). Source-map upload to the collector
(`sourcemaps`). GitHub Actions do not deploy anything.
