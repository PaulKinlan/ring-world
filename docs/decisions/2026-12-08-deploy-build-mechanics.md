# How Workers Builds builds the monorepo, and where ENV=dev comes from

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude Code (Claude Opus 5.5), task `deploy-pipeline`

## Context
Task `docs/tasks/deploy-pipeline.md` makes the top level of `wrangler.jsonc` production
and adds a `previews` block. Three details the task left open turned out to matter.

## Decision
1. Workers Builds' own dependency install is off (`SKIP_DEPENDENCY_INSTALL=1`), and
   `scripts/build-for-deploy.mjs` runs `pnpm install --frozen-lockfile` at the repository
   root: the build's root directory, `apps/collector`, has no lockfile and uses
   `workspace:` dependencies.
2. Preview migrations use a second config, `apps/collector/wrangler.preview-migrations.jsonc`,
   because `wrangler d1 migrations apply` reads only top-level databases (Cloudflare's
   documented pattern). Its database must match `previews.d1_databases`.
3. Because the top level is now `ENV=prod`, local development and tests set `ENV=dev`
   themselves: `--var ENV:dev` in the `dev:fixture` script and a default in
   `src/test/worker.ts`. These two lines sit outside the task's `owns` list, in the same
   package, and are the smallest change that keeps the collector's tests meaning what
   they meant.

## Consequences
A new D1 binding needs adding in three places (top level, `previews`, and the migrations
config if it is the preview database). Anyone running the Worker locally without the dev
script gets production behaviour (no `/_/dev/recent`), which is the safe default.
