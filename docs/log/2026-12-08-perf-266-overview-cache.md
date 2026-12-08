# 2026-12-08 — Overview 2-ring LRU cache & band retry (`Refs #266`, PR 1 of 2)

- **Tool / model:** Antigravity (`auto`), worker `worldgen-terrain`
- **Issue:** `#266` (`Refs #266` — implements items 1 and 2 in `apps/web/src/integration/worldgen-link.ts`; item 3, the GPU overview horizon skirt in `packages/render/src/terrain/`, stays cleanly decoupled for follow-up PR 2 so `#266` remains open until complete).
- **Branch:** `antigravity/perf-266-overview-cache` (branched off `origin/main` `5d263ef`)

## Changes

- `apps/web/src/integration/worldgen-link.ts`:
  - Added `OVERVIEW_CACHE_MAX_RINGS = 2` and `OVERVIEW_BAND_MAX_RETRIES = 1`, plus read-only `overviewCacheSize` on `WorldgenLink`.
  - Added an LRU `Map<RingKey, CachedOverview>` caching completed overview band sets (matching `(width, height)`) so switching back and forth between two presets (e.g. `great` ↔ `orbital`) replays all bands synchronously into `SkyPass` (`cached: true`, `ms: 0`) with zero `genOverview` re-submissions, and evicts the least-recently-used entry once a third distinct ring finishes.
  - Preserved incomplete `OverviewInlandWater` accumulation across cached ring hops: `stopInland()` folds any pending throttled dirty rows (`applyDirtyInland(false)`) straight into the cached band buffers before leaving the ring; returning resumes via `startInland(..., cached)` and skips `inland.added.has(provinceId)` in `pumpInland()` while re-submitting provinces whose jobs were cancelled mid-flight (keeping `w.stamped` strictly consistent with `band.albedo` per `packages/worldgen/src/overview/inland-water.ts:442`, and releasing `entry.inland = null` with `inlandComplete = true` once all provinces finish and flush).
  - Added a monotonic `overviewGen` generation guard (preventing stale `A -> B -> A` rejections/resolutions from mutating active state or triggering spurious retries), removed settled/retried job IDs from `pending` via `removeId`, and added bounded 1× retry at `OVERVIEW_PRIORITY` for rejected or unexpected-kind `genOverview` band jobs. Final failure after the retry logs `obs.error`, avoids caching the incomplete band set, still finishes `worldgen.overview` telemetry (`failed`, `retried`, `cached: false`) instead of leaving `left > 0` stuck forever, and starts inland water when at least one band arrived.
- `apps/web/src/integration/worldgen-link.test.ts`:
  - Extended `fakePool()` with `reject` and added 5 unit tests covering 2-ring LRU replay & eviction, preserved folded inland water / skip-completed / retry-cancelled province resume across `A -> B -> A`, single-retry recovery, bounded retry exhaustion without caching incomplete overviews, and `overviewGen` cancellation guards (including cancelling an in-flight retry job).

## Checks (`node`, Mac, off GPU)

- `pnpm exec biome check` (`apps/web/src/integration/worldgen-link.{ts,test.ts}`) — PASS (0 errors / 0 warnings)
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` — PASS
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts` — PASS (`16/16`, `130 ms`)
- `pnpm --filter @arcward/web build` — PASS (`265 ms`, `worldgen-link-*.js` `9.28 kB`)
