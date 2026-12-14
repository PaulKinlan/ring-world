# 2026-12-14 — Batch terrain/water queries and reuse CarveSet blocks in `migrationJourneys` (`#6092`)

- **Issue:** `#6092` (`Closes #6092`)
- **Contributor:** `[antigravity gemini-flash-next (render-trees)]`
- **Branch:** `antigravity/perf-6092-journeys-batch-cache`

## Root Cause

Profiling `migrationJourneys` (`packages/worldgen/src/journeys/journeys.ts`) on `SMALL`, `ORBITAL`, `CLASSIC`, `GRAND`, and `ONEILL` showed:
- `41.6%` of warm inclusive runtime came from `pointBlockCache` thrashing inside `carvePoint` (`groundAndWaterAt` and the 4 finite-difference `heightAt` slope probes per standable candidate): `pointBlockCache` only caches 16 slots of `64 m` (`4x4`), whereas `snap(..., 150..800)` and `legCheck` (`10` samples across `1.5..40 km`) sweep hundreds of `64 m` blocks per call, triggering >1,000 redundant `gatherRegion` calls.
- Each failed `probe()` also allocated `RingPos` and `StandableProbe` objects and ran an unused `sampleProvinceInto()` blend query for metadata (`maxAmpM`, `ridgeWeight`) that `migrationJourneys` discards.
- `stopAlong()` computed per-fan-angle `dcos`/`dsin` calls on every step and probed targets whose `snap` disk was geometrically unable to pass `consider()` (outside rim, outside `[0.35*legM, 1.35*legM]` annulus, below `MIN_ALIGN`, or inside an earlier stop's exclusion radius).

## Changes

- **`packages/worldgen/src/journeys/terrain-cache.ts`:**
  - Added generation-scoped `JourneyTerrainSession` (`beginJourneyTerrainSession` / `endJourneyTerrainSession`) backed by a 64-slot (16x4 set-associative) pool of adaptive `CarveSet` blocks (`4096 m` on `C >= 524 km`, `2048 m` on `131–524 km`, `1024 m` on `16–131 km`, `512 m` below `16 km`), padded by `+1 m` on all 4 sides so `+-0.5 m` slope neighbors stay inside the block.
  - Added `probeStandablePosCached` and `evalGroundAndWaterCached` matching `probeStandableAbs` and `groundAndWaterAt` 0-ULP bit-for-bit without `StandableProbe` / failed-probe `RingPos` allocations or unused `sampleProvinceInto()` queries, skipping `carveInSet` when `provinces.length === 0 && !fineGrid` and reusing `(ts0, set)` across interior slope neighbors.
  - Added `fillNormPosInto` and `canSnapReachConsider` (triangle-inequality pruning with `1e-3` IEEE-754 slack).
  - Explicitly clears `RingContext` and `ProvinceCarve` references in `endJourneyTerrainSession` (`finally`) so no cross-call world references are retained.
- **`packages/worldgen/src/journeys/journeys.ts`:**
  - Routed `snap()`, `probe()`, and `legCheck()` through `JourneyTerrainSession` (`legCheck` returns an integer bitmask with zero allocations), hoisted precomputed `FAN_COS_SIN` trig pairs, reused a single scratch `featureQueryPos` for `featuresNear`, cached `resolveFeatureOptionBBandPairs(spec)` once per run, and preserved exact left-to-right float evaluation order.
- **`packages/worldgen/src/journeys/journeys.test.ts`:**
  - Added 0-ULP parity tests for `probeStandablePosCached` and `evalGroundAndWaterCached` vs `probeStandableAbs` and `groundAndWaterAt` across `small`, `orbital` (fine lattice), `islandThreeBanded` (`oneill-banded-v1` + Option B windows), and `glacial-icecap` across tile, block, and wrap seams.
  - Added multi-ring interleaving session-isolation parity tests and `canSnapReachConsider` boundary tests.

## Measurements

### Benchmark (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter life.bench`)

| Metric | Baseline (`07b9610f0`) | After (`#6092`) | Delta |
| --- | --- | --- | --- |
| `journeys: migrate+herd` (`pure-ts`, p50) | `33.82 ms` | `8.57 ms` | `-74.7%` (`3.95x`) |
| `journeys: migrate+herd` (`pure-ts`, p95) | `38.90 ms` | `27.40 ms` | `-29.6%` |
| `journeys: migrate+herd` (`pure-ts`, IQR) | `[33362.0, 34146.8] us` | `[8400.1, 9179.5] us` | — |
| `journeys: migrate+herd` rate | `30/s` | `104/s` | `3.47x` |

### Cold Budget & Parity Verification

- `journeys.test.ts` `measureBudget` (cold `ringContext` + `journeyEcologyGrid` + `migrationJourneys`): `59.6 ms` (raw `67.5 ms`) -> `40.3 ms` (raw `42.7 ms`; budget `400 ms`).
- 64-snapshot golden `JSON.stringify` check across all `presets`, `cylinderPresets`, `SMALL`, `ORBITAL`, `ONEILL`, `{ near }`, and years `0, 1, 3`: `0` mismatches (`64/64` bit-identical).
- Standalone warm `SMALL` loop (30 runs): `13.04 ms` -> `4.93 ms` p50 (`min=4.70 ms`, `max=6.13 ms`).
- `@arcward/worldgen` `lint` (660 files), `typecheck`, and `vitest run --project node src/journeys/journeys.test.ts` (`15/15` tests): passed.
