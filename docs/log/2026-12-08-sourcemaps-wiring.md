# Wire source map resolution and private deploy maps in collector (#37 PR 2)

- **Tool / model:** Antigravity (`gemini-4-neon-high`)
- **Date:** 2026-12-08
- **Issue:** #37 (PR 2 of 2; follows merged PR #164)
- **Branch:** `antigravity/sourcemaps-2-wiring`

## Scope

Follow-up wiring PR approved on coordination issue #114 (`[claude planning]` sweep at 04:27 UTC), adding the collector/deploy wiring files to `docs/tasks/sourcemaps.md` `owns`. Because this PR updates a task file, merge is left to the planning agent.

## Changes

- `docs/tasks/sourcemaps.md`: Expanded `owns` per planning approval on #114.
- `apps/collector/migrations/2026-12-08-resolved-stack.sql`: Additive nullable column `ALTER TABLE errors ADD COLUMN resolved_stack TEXT;` so existing production and preview rows remain valid.
- `apps/collector/src/router.ts`: Guarded public routes with `isBlockedSourceMapPath(pathname)` returning HTTP 404 (with full security headers) for any `.map` or `/__sourcemaps__` request instead of falling through to SPA `index.html` or static assets.
- `apps/collector/src/routes/obs.ts`:
  - Added isolate-scoped LRU `SourceMapStore` cache (`WeakMap<Fetcher, Map<string, SourceMapStore>>`, capped at 4 origins) backed by `env.ASSETS`.
  - Updated `planBatch` to resolve top error stack frames via `resolveStack`, store both scrubbed raw `stack` and scrubbed `resolved_stack`, and compute `fingerprint` from resolved frames when at least one frame resolves.
  - Updated `insertStatement` `ON CONFLICT(fingerprint) DO UPDATE` with `resolved_stack = COALESCE(excluded.resolved_stack, errors.resolved_stack)`.
- `apps/collector/scripts/build-for-deploy.mjs`: Added exported `relocateSourceMaps(distDir)` step after `@arcward/web` build to move emitted `*.map` files into `apps/web/dist/__sourcemaps__/` and strip trailing `//# sourceMappingURL=*.map` lines without shifting code line numbers.
- `apps/collector/src/worker.test.ts` & `apps/collector/src/sourcemaps/sourcemaps.test.ts`: Added E2E Worker tests for public 404 on `.map` and `/__sourcemaps__` paths, migration `resolved_stack` schema check, cross-build resolved fingerprinting in `planBatch`, `COALESCE` conflict SQL, and `relocateSourceMaps` idempotency.

## Verification

- `pnpm --filter @arcward/collector typecheck && pnpm --filter @arcward/collector lint && pnpm --filter @arcward/collector test`: 9 test files, 93/93 tests passed (2.66 s).
- `node apps/collector/scripts/build-for-deploy.mjs`: built `@arcward/web` in 226 ms and relocated all 4 emitted maps (`index`, `render`, `sim`, `worldgen`) into `apps/web/dist/__sourcemaps__/assets/*.js.map`, leaving 0 `.map` files in `apps/web/dist/assets/`.
- `node tools/check/src/cli.ts`: passed.
