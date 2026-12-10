# 2026-12-10 — Worldgen OPFS Overview Cache, SectorFeatures Transferables & Off-Main Model Site Worker

**Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
**Branch:** `antigravity/perf-worldgen-opfs-and-transferables`

## Summary
Implements Rank #7b of the performance & architecture sweep:
1. **Zero-copy `SectorFeatures` binary packing & transferable job output (`packages/worldgen/src/features/`):**
   - Added `pack.ts` (`packSectorFeatures` / `unpackSectorFeatures`) with a 24-byte aligned header + 64-byte lossless per-feature binary layout (`Float64` ring coords/score/sizeM + `Uint32` id/kindId/nameSeed) and strict magic/version/bounds validation.
   - Updated `packages/worldgen/src/features/job.ts` (`genSectorFeatures`) to pack and transfer `packed: ArrayBuffer` in `transfer: [packed]` while preserving `result.data` for 100% compatibility with `@arcward/core` contracts.
2. **Bounded, versioned OPFS worldgen cache (`apps/web/src/integration/opfs-tile-cache.ts` + `worldgen-link.ts`):**
   - Added `createOpfsWorldgenCache` storing deterministic binary arch overview bands (`AWOV`) and coarse terrain tiles (`AWTI`) under `arcward-worldgen-cache-v1` keyed strictly by `(GEN_VERSION, ringKey, kind, key)` with FNV-1a 64-bit safe filenames, 32 MiB / 64-entry LRU eviction, automatic purge on `GEN_VERSION` bump, and graceful no-op fallback when OPFS is unavailable (private mode / Node tests).
   - Wired `opfsCache` into `linkWorldgen()` so repeat visits load arch overview bands straight from OPFS (0 `genOverview` worldgen jobs on cache hit) and persist freshly generated bands asynchronously on cold visits.
3. **Off-main-thread model-site worker (`apps/web/src/models/site-worker.ts`, `tile-cache.ts`, `boot.ts`):**
   - Added dedicated `site-worker.ts` running `ringContext` + `modelSitesFor` off the main thread.
   - Added non-blocking `collectCachedAndMissing()` & `ingestTiles()` to `ModelSiteTileCache`.
   - Removed the static `@arcward/worldgen` import from `apps/web/src/models/boot.ts`, offloaded tile sweeps to `site-worker.ts` automatically in browsers, and pre-warmed the worker + initial tile query concurrently with `manifest.json` fetch (with synchronous injected-query support and lazy fallback when `Worker` is unavailable).

## Verification
- `./node_modules/.bin/biome check` (`14` touched files): **14 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`, `apps/web/tsconfig.json --noEmit`, `apps/web/tsconfig.node.json --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- `@arcward/worldgen` full Node + Chromium suite (`pnpm check`): **144/144 active files (1 skipped), 100% PASS** (`sectorFeatures` small `0.86 ms` norm, great `5.30 ms` norm, `featuresNear` `2.79 us` norm; `features/worker.browser.test.ts` `2/2 PASS`).
- `@arcward/web` targeted Node Vitest (`src/integration/opfs-tile-cache.test.ts`, `src/integration/worldgen-link.test.ts`, `src/models/site-worker.test.ts`, `src/models/packer.test.ts`, `src/models/render-bridge.test.ts`, `src/skeleton/bundle-diet.test.ts`): **6/6 files, 46/46 PASS** (`0` `genOverview` jobs on warm OPFS reload vs `2` on cold visit; `0` main-thread `modelSitesFor` calls in worker mode).
- Real Chromium Vitest (`--project chromium-isolated`):
  - `packages/worldgen/src/features/worker.browser.test.ts`: **1/1 file, 2/2 PASS** (`1.35 s`; `small` `1.41 ms`, `great` `4.43 ms`, `featuresNear` `0.845–1.155 us`).
  - `apps/web/src/flags/models.browser.test.ts`: **1/1 file, 3/3 PASS** (`191 ms` after concurrent worker pre-warm, down from `468 ms`; real `site-worker.ts` streaming live ruin sites off-main-thread).
- `@arcward/sim` full Node suite (`pnpm check`): **75/75 active files (1 skipped), 594/594 PASS**.
- `@arcward/collector` full Node + live `workerd`/D1 suite (`pnpm check`): **34/34 files, 278/278 PASS**.
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,196` modules)**.
