# 2026-12-14 — perf(worldgen): WASM v128 curvature scan + bounded sectorFeatureCache (#6096)

- **Issue:** `#6096` (`found`, `perf`, `size-M`): `sectorFeatures(new) grid-wasm` ran at `28.107 ms` mean (`28.955 ms` baseline p50 in `bench:logic`) because `sectorFeatureCache` used `WeakMap<RingContext, ...>` object-identity keys, causing every `ringContext(spec)` call to miss both `sectorFeatureCache` and `provinceCarve` caches while running 8-neighbor curvature, `.sort()` on every `insertDiverse`, and per-call scratch allocations.
- **Branch:** `antigravity/perf-6096-sector-features-wasm`
- **Owner / Tool:** `antigravity` (`gemini-4-hydrogen`)

## Changes

- `packages/worldgen/src/features/wasm/features-grid-kernel.wat` (`3,544 B -> 4,087 B <= 4,096 B`, bounded 5 pages `320 KiB`, zero Relaxed SIMD):
  - Added `scanCurv(nx, ny, wl)` using Fixed-Width `v128` (`f64x2`) SIMD to evaluate 8-neighbor `minNeigh`, `wallMax`, `(kS, kU)` principal curvatures, and eigenvalues `(lamMin, lamMax)` in-place on `OUT_BASE_H`, reusing pre-allocated `65536..268287` scratch memory (`OUT_CURV` + `CAND_ACTIVE`) and column Option B glazing masks (`COL_MASK`).
- `packages/worldgen/src/features/wasm/tables.ts` & `packages/worldgen/src/features/wasm/runtime.ts` (`552 <= 615` LOC):
  - Extracted shared linear-memory table helpers into `tables.ts`, added `fillAndScanSectorWasm(...)` and `setFeaturesWasmDisabledForTest(...)`, and regenerated `features-grid-kernel.wasm` + `bytes.ts` via `node src/features/wasm/build.ts`.
- `packages/worldgen/src/features/sector-candidates.ts` (`321` LOC) & `packages/worldgen/src/features/sector.ts` (`693 <= 876` LOC):
  - Extracted coarse candidate collection into `sector-candidates.ts`, replacing per-insert `Array.prototype.sort()` calls with bounded in-place insertion in `insertDiverseList` and eliminating repeated bucket/array allocations.
  - Replaced `WeakMap<RingContext, ...>` for deterministic built-in generators with a bounded ring-scoped LRU cache (`MAX_CACHED_RINGS = 8`, `SECTOR_CACHE_LIMIT = 64`, `WeakMap` retained for custom pluggable JS generators), plus pre-allocated module scratch typed arrays (`sectorXsScratch`, `sectorYsScratch`, `sectorHeightsScratch`, `sectorColMaskScratch`) and single-pass Option B column masks.
- `packages/worldgen/src/features/wasm.test.ts` & `packages/worldgen/src/features/features.test.ts`:
  - Added `0`-ULP bit-exact `scanCurv` tests across all 5 presets + Option B `caps`, end-to-end `sectorFeatures()` WASM vs pure-TS parity tests, and bounded cross-context `sectorFeatureCache` hit + LRU eviction + non-aliasing tests.

## Measurements (`vitest bench` `features.bench.ts` + targeted microbench)

| Metric | Before | After | Delta |
| --- | --- | --- | --- |
| `sectorFeatures(new) grid-wasm` (`features.bench.ts` mean) | `28.1071 ms` (`p99 = 29.9487 ms`) | `0.1212 ms` (`p75 = 0.1042 ms`, `p99 = 0.1598 ms`) | **`232x` faster** |
| `features-grid-kernel.wasm` binary size | `3,544 B` | `4,087 B` (`<= 4,096 B` cap) | Within sync cap, `0` extra WASM pages |
| `fillAndScanSectorWasm` (`54x28` grid + `scanCurv` `v128`) | `210.8 us` (`fill + JS scan`) | `213.2 us` (`fill + v128 scan`, `0` ULP diff) | Parity verified, `0` extra allocs |

## Verification

- `node packages/worldgen/src/features/wasm/build.ts --check`: passed (`features-grid-kernel.wasm=4087B, features-probe-kernel.wasm=4075B; limit 4096B each`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/features/`: `7/7` files, `40/40` tests passed.
- Stage 1 off-GPU `pnpm check --strict --browser=none` and Stage 2 Chromium `pnpm check --strict` results recorded on `PR #6098`.
