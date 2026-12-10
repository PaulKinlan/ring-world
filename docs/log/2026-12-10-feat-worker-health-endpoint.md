# Public `GET /health` Endpoint & Hosted Build Commit Metadata

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-worker-health-endpoint`
- **Scope:** `apps/collector/scripts/build-for-deploy.mjs`, `apps/collector/src/env.ts`, `apps/collector/src/router.ts`, `apps/collector/src/routes/health.ts`, `apps/collector/src/routes/health.test.ts`, `apps/collector/src/test/worker.ts`, and this log file only (`0` edits to `wrangler.jsonc`, `packages/core`, `apps/web/`, or `pnpm-lock.yaml`).

## What Changed

1. **Build-Time Commit Metadata (`apps/collector/scripts/build-for-deploy.mjs`):**
   - Added exported `writeBuildMeta(distDir, opts?)` that resolves the deployed commit SHA from `WORKERS_CI_COMMIT_SHA || CF_PAGES_COMMIT_SHA || GITHUB_SHA || git rev-parse HEAD` (strictly validated against `/^[0-9a-f]{7,40}$/i`) plus `shortCommit`, `commitUrl` (`https://github.com/PaulKinlan/ring-world/commit/<sha>`), `branch`, and `builtAt`, writing `apps/web/dist/__build-meta.json` on every Cloudflare Workers Builds deploy (production and branch previews) without touching tracked files or `wrangler.jsonc`.
2. **Public `GET /health` & `HEAD /health` (`apps/collector/src/router.ts`, `apps/collector/src/routes/health.ts`, `apps/collector/src/env.ts`):**
   - Routed `GET /health` and `HEAD /health` alongside existing `GET /_/health` (while blocking direct public reads of `/__build-meta.json` with `404`).
   - Returns `200 OK` JSON (`Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`) with `{ ok, status, env, isolation, commit, shortCommit, commitUrl, branch, builtAt }` (plus optional `?db=1` D1 check returning `503` + `status: 'degraded'` with prod error redaction on DB failure).
   - Resolves commit metadata from explicit Worker env vars first (`BUILD_COMMIT_SHA` / `WORKERS_CI_COMMIT_SHA` / `CF_PAGES_COMMIT_SHA` / `GITHUB_SHA`), falling back cleanly to `env.ASSETS` `/__build-meta.json` (cached per `Fetcher` via `WeakMap`, ignoring SPA HTML fallback cleanly).
3. **Tests (`apps/collector/src/routes/health.test.ts`):**
   - Added unit + live `workerd` + real D1 E2E tests covering SHA validation, env & asset metadata resolution, `writeBuildMeta`, `GET /health`, `GET /health?db=1`, `HEAD /health`, `POST /health` (`405`), `404` on `/__build-meta.json`, prod D1 error redaction, and legacy `GET /_/health` parity.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/collector/scripts/build-for-deploy.mjs apps/collector/src/env.ts apps/collector/src/router.ts apps/collector/src/routes/health.ts apps/collector/src/routes/health.test.ts apps/collector/src/test/worker.ts`: **6 files, 0 issues**
- `pnpm exec tsc -p apps/collector/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/collector exec vitest run src/routes/health.test.ts src/routes/dev-recent.test.ts` (incl. live `workerd` + real D1 E2E): **2/2 files, 10/10 PASS**
