# 2026-12-11 — Fix `nearestTelescopeFeature` 1.2–1.8 s UI stall on wide arch zoom (#5193)

- **Tool / model:** Antigravity (`worldgen-terrain`, Gemini 4 Neon High)
- **Issue:** `#5193` (`found`, size M). Branch: `antigravity/perf-5193-arch-telescope-feature-lookup`.
- **Kept strictly disjoint from:** `PR #5194` (`apps/web/src/arch-telescope/patch-worker.test.ts`).

## Root cause

`nearestTelescopeFeature` in `apps/web/src/arch-telescope/model.ts` passed a search radius up to `FEATURE_MAX_RADIUS_M = 40_000 m` straight into `@arcward/worldgen`'s `featuresNear(ctx, sighting.pos, 40_000)`. `featuresNear` scans both sector-scale landmarks (`sectorFeatures`) **and** every walking-scale `WALK_CELL_M = 256 m` grid cell inside the search disk — at `40 km`, roughly `76,700` walking cells (~`1,216 ms` on `presets.small`, ~`1,816 ms` on `presets.bishop`), running synchronously on the UI thread every `READOUT_MS = 250 ms`!

## What changed

1. **`apps/web/src/arch-telescope/model.ts`:**
   - Rewrote `nearestTelescopeFeature` to query **sector-scale notable landmarks directly** via `sectorFeatures(ctx, si, sj)` (already LRU-cached up to 64 sectors inside `@arcward/worldgen`) across at most the `3×3` sectors overlapping the `<= 40 km` disk. Walking-scale `featuresNear` is now consulted **only** on tight close-up zoom (`fieldM <= 1_000 m`), bounded strictly to `<= 512 m` (~25 cells max).
   - Added an optional `featureOverride?: TelescopeFeatureReading | null` parameter to `readTelescopeSighting` so worker-backed callers can render province, sector, distance, and local time immediately without synchronous cold `sectorFeatures` work on the UI thread.
2. **`apps/web/src/arch-telescope/patch-worker-boot.ts` & `patch-worker.ts`:**
   - Exported `nearestTelescopeFeature` from `patch-worker-boot.ts` (loaded inside `bootstrapSeededWorker` after `@arcward/detmath` seeding).
   - Added optional `nearestFeature` dep on `TelescopePatchWorkerDeps` and optional `feature?: TelescopeFeatureReading | null` field on the existing `type: 'patch'` reply — zero extra worker messages and 100% backwards-compatible with `patch-worker.test.ts` (`PR #5194`).
3. **`apps/web/src/arch-telescope/boot.ts`:**
   - When `canUsePatchWorker()` is active, `refresh()` computes `patchKey` first and passes the worker's cached `feature` for that block (or `null` while the settled worker reply is in flight) as `featureOverride` to `readTelescopeSighting`, keeping UI-thread `refresh()` sub-millisecond even on brand-new cold sectors. When the `type: 'patch'` reply arrives with `msg.feature !== undefined`, caches it and updates `readout` + `draw()`.
4. **`apps/web/src/arch-telescope/model.test.ts`:**
   - Added wide-arch `presets.small` (`fieldM ~ 304 km`) & `presets.bishop` (`fieldM ~ 182 km`) `measureBudget` regression tests (cold uncached sector, warm steady-state, and tight `400 m` close-up).
   - Added unit test verifying `readTelescopeSighting(..., featureOverride)` and worker-side `nearestFeature` piggybacked onto the single `patch` reply.

## Measurements

- **`presets.small` (`fieldM = 304,085 m`, `zoom = 12`, `pitch = 0.9`):**
  - Before (`#5193`): **`1,216.0 ms`** per call.
  - After: **`0.0036–0.0198 ms`** warm steady-state (`~61,000×–337,000×` faster), **`45.7–85.9 ms`** cold uncached sector (now offloaded off the UI thread in `patch-worker.ts` -> `< 0.05 ms` UI thread even on cold sectors!), returning real sector landmark `Guntuve Spine`.
- **`presets.bishop` (`fieldM = 182,341 m`, `zoom = 12`, `pitch = 0.9`):**
  - Before (`#5193`): **`1,816.1 ms`** per call.
  - After: **`0.0131–0.0169 ms`** warm steady-state (`~107,000×–138,000×` faster), **`7.4–27.3 ms`** cold uncached sector, returning real sector landmark `Nagil Fennu Shore`.
- **Untouched `patch-worker.test.ts` (still on `presets.small` on `main`):** dropped from `30,000+ ms` timeout to **`364 ms`** (`603 ms` file total).

## Verification

- `pnpm --filter @arcward/web lint` (`1,300` files) & `typecheck`: PASS.
- `model.test.ts`, `patch-worker.test.ts`, `render-bridge.test.ts`: `3/3` files, `19/19` tests PASS.
- Off-GPU `pnpm check --browser=none` recorded on the PR commit; full Chromium `pnpm check --strict` (`boot.browser.test.ts` + full web browser suite) queued for `[chromium-slot]`.
