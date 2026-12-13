# Perf Log — Track B CPU Hill-Climbing Iteration #6 (`Refs #5376`, Design 64)

- **Date:** 2026-12-12
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Branch:** `antigravity/perf-5376-hillclimb-iter-6` (cut from `origin/main` `76828fd55`)
- **Scope:** Strictly inside `packages/worldgen/src/caves/` (`entrances.ts`, `entrance-cache.ts`, `types.ts`, `caves-v2.test.ts`), completely disjoint from `features/`, `terrain/`, and `water/`.

## 1. Profiling Untouched `@arcward/worldgen` Subfolders (`overview/`, `climate/`, `caves/`)

Measured on `76828fd55` (`presets.great`, Node Vite-SSR):
- `overview`: `generateOverview(great 16384x64)` WASM `38.05 ms` (already accelerated `4.55x` by `overview-kernel.wasm` `3,301 B`, `WAT_RECOMMENDED ROI=1561`, once per boot).
- `climate`: `ringContext + ringClimate(great)` cold `1.79 ms`; `climateInto x4096` WASM `0.921 ms` (`0.22 us/call`).
- **`caves/entrances`**: `queryNearbyCaveEntrances x500` cold `37.568 ms` (**`75.1 us/call`**; `386.4 us/call` on fully uncached `great` 2 km scan), `caveEntrancesNear x500` warm `12.295 ms` (`24.6 us/call`), `caveSampleInto x4096` WASM `0.220 ms` (`caves-kernel.wasm` `2,586 B`).

`classifyWatVsTsCandidate` (`tools/bench/src/auto-research/wat-vs-ts.ts`) verdict:
- `ALGO_TS_FIRST` (`ROI = 7`) for `caves/entrances queryNearbyCaveEntrances (cold 2km)` and (`ROI = 6`) for `caveEntrancesNear (4km)` — host callbacks (`heightAt`, `baseFoundationHeightAt`, `sampleProvinceInto`, `isCavePosInOneillWindow`) + heap allocations (`${ix},${iu}` template strings, `[cx, cu]` jitter arrays, `{ entrance, distSq }` hit objects, `hits.map(...)`).

## 2. Design 64 `ABBAABBA` Gate & Parity Rules

Using `evaluateHillClimbGate` (`tools/bench/src/auto-research/hillclimb.ts`) with `buildInterleavedSchedule('ABBAABBA', 2)` (`8` pairs per workload, `requireNonOverlappingIqr: true`, `minImprovementPct: 2.0`):
- **Parity:** `0-ULP` (`Object.is` on `id`, `kind`, `theme`, `radiusM`, `topHM`, `bottomHM`, `depthM`, `pos.{ts0,s,u,h}`, `distanceM`, `bearingRad`, `verticalDeltaM`, `distHoriz`) across `great`, `small`, `karst-towers-v1`, and O'Neill Option B `bands: 6` across `nearby`, `near`, and `sampleEntranceCylinderAt`.
- **LOC guardrails:** `packages/worldgen/src/caves/entrances.ts` shrunk from `608` (`max-loc` cap = `608`) to `328` LOC; new `packages/worldgen/src/caves/entrance-cache.ts` = `562` LOC (`<= 600`); `types.ts` = `356` LOC (`<= 600`).

## 3. Hypotheses Evaluated (Kept & Reverted)

### A vs A Baseline Calibration (`H0-calib`)
- `cold-nearby-2km`: `383.864 vs 422.514 us` (`REVERT-REGRESSION`)
- `warm-nearby-2km`: `7.037 vs 6.991 us` (`REVERT-NEUTRAL`)
- `entrances-near-4km`: `22.392 vs 22.728 us` (`REVERT-REGRESSION`)
- `cylinder-probe`: `0.247 vs 0.246 us` (`REVERT-NEUTRAL`)

### Hypothesis H1 (**REPLACED BY H2**): Pre-Cache Exact-Jitter Distance Rejection + `jitterNormS`/`jitterNormU`
Moving `jitter` + `cellCenterToTS` + `deltaPosS` **in front of** `entranceCache.get` accelerated `cold-nearby-2km` (`422.554 -> 324.623 us`, **`-23.18%`**, `8/8` wins), **but regressed warm cached queries** (`warm-nearby-2km`: `+25.80%`, `6.978 -> 8.779 us`; `entrances-near-4km`: `+35.57%`, `21.815 -> 29.575 us`) by re-hashing jitter and `floorMod` on already-cached cells. Replaced immediately with cache-first miss-only rejection in `H2`.

### Hypothesis H2 (**KEPT**): Monomorphic Packed Numeric Cache + `[0.25, 0.75]` Bounds + Cache-First Miss-Only Rejection
**Design:**
1. Replaced `Map<string, CaveEntrance | null>` (`${ix},${iu}` template string keys) with monomorphic numeric `Map<number, CaveEntrance | null>` (`(iu + 0x10_0000) * 0x1_0000_0000 + ix`, plus `entranceOverflowCache`/`starwellOverflowCache` fallback when outside bounds).
2. Tightened `minIu..maxIu` and `minDx..maxDx` bounds to the exact `[0.25, 0.75]` jittered sub-cell interval (`+- 1e-9` FP slack).
3. Checked `hProb < maxProbU32` and `numCache.get(packedKey)` **first** (zero jitter re-hash on warm hits), computing `jitter` -> `(ts0, localS, u)` -> `deltaPosS` vs `maxCenterDistSq` **only on cache misses**, skipping `isCavePosInOneillWindow`, `sampleProvinceInto`, `heightAt`, `baseFoundationHeightAt`, `surfaceSlopeAt`, and cache insertion for out-of-circle cells.
4. Eliminated `[cxNorm, cuNorm]` tuple allocations and `hits.map(...)`.

**Measurements vs `origin/main` (`76828fd55`):**
- `cold-nearby-2km`: **KEEP** (`388.665 -> 314.756 us`, **`-19.02%`**, `8/8` wins, zero IQR overlap).
- `warm-nearby-2km`: **KEEP** (`7.222 -> 4.969 us`, **`-31.19%`**, `7/8` wins, zero IQR overlap).
- `entrances-near-4km`: **KEEP** (`21.910 -> 16.559 us`, **`-24.42%`**, `8/8` wins, zero IQR overlap).
- `cylinder-probe`: `0.245 -> 0.251 us` (`+2.52%`, `REVERT-NEUTRAL` when `hashCell2U32` was cross-module).

### Hypothesis H3 (**REVERTED**): `iu` Outer Loop (`dx` Inner Loop)
Swapping loop order to `iu` outer / `dx` inner moved `floorMod(centerIx + dx, periodS)` inside the `iu` loop (`~8x` more `floorMod` calls) and regressed `warm-nearby-2km` by **`+13.24%`** (`5.075 -> 5.747 us`, `0/8` wins) and `entrances-near-4km` by **`+33.32%`** (`18.597 -> 24.793 us`). Reverted to `dx` outer / `iu` inner (`H3b`).

### Hypothesis H3b (**KEPT**): `dx` Outer Loop + Hoisted `uHalfMax` Band + Pooled Zero-Alloc Hit Slots + Colocated `sampleEntranceCylinderAt`
Keeping `dx` outer / `iu` inner, hoisting `effMinIu`/`effMaxIu` `uHalfMax` trimming outside the loops, pooling `EntranceHitPool` slots (`{ entrance, ds, du, distSq }`) with allocation-free insertion sort (`n <= 24`) and reusing `(ds, du)` in `queryNearbyCaveEntrances`, plus colocating `sampleEntranceCylinderAt` with `hashCell2U32` in `entrance-cache.ts`:
- `warm-nearby-2km` improved an additional **`-11.99%`** over `H2` (`4.803 -> 4.228 us`, `8/8` wins, zero IQR overlap).

## 4. Final Cumulative `H2+H3b` Gate & Verification (`origin/main` vs Final Code)

**Final Cumulative `ABBAABBA` Gate (`origin/main` `76828fd55` vs final `H2+H3b`):**
- Parity: `ok: true` (`0-ULP Object.is across great/small/karst/oneill nearby, near & cylinder`)
- `cold-nearby-2km`: **KEEP** — `386.422 us` (`Q1=358.260, Q3=391.139`) -> `299.150 us` (`Q1=288.353, Q3=342.272`), **`-22.58%`** (`-87.272 us`), `8/8` wins, zero IQR overlap.
- `warm-nearby-2km`: **KEEP** — `6.474 us` (`Q1=6.431, Q3=6.545`) -> `4.023 us` (`Q1=4.017, Q3=4.111`), **`-37.86%`** (`-2.451 us`), `8/8` wins, zero IQR overlap.
- `entrances-near-4km`: **KEEP** — `21.386 us` (`Q1=20.951, Q3=21.465`) -> `15.935 us` (`Q1=15.873, Q3=15.996`), **`-25.49%`** (`-5.450 us`), `8/8` wins, zero IQR overlap.
- `cylinder-probe`: `0.230 us` -> `0.217 us` (`-5.92%`, `5/8` wins, below `0.02 us` abs threshold).

**Checks Run:**
- `pnpm exec biome check --write packages/worldgen/src/caves/` — clean (`16` files).
- `wc -l`: `entrances.ts` = `328 <= 608`, `entrance-cache.ts` = `562 <= 600`, `types.ts` = `356`.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/caves/`: `4/4` files, `17/17` tests passed (`1.65 s`), including new `0-ULP` packed cache, negative `iu`, wrap-seam, and `> 24` entrance count test in `caves-v2.test.ts`.
