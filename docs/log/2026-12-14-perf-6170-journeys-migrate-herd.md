# Session Log: 2026-12-14 — #6170 Optimize `migrationJourneys` (`journeys: migrate+herd`)

- **Issue:** #6170 (`perf(worldgen/journeys): optimize migrationJourneys stop search, pruning, and terrain probe evaluation`)
- **Branch:** `antigravity/perf-6170-journeys-migrate-herd` (base `059df55b2`)
- **Scope:** `packages/worldgen/src/journeys/**` only (`0` edits outside `journeys/` and `docs/log/`)

## Root Causes Diagnosed (Node V8 CPU Profiler + `bench:logic`)

Baseline on `origin/main@059df55b2`:
- `pnpm --filter @arcward/tool-bench run bench:logic -- --filter life.bench`:
  - `journeys: migrate+herd` (`pure-ts`): **`p50 = 7.60 ms`**, `p95 = 7.98 ms`, IQR `[7458.0, 7811.9] us`, rate `131/s`.

V8 CPU sampling identified four primary hotspots in `migrationJourneys`:
1. **`stopAlong` exhaustive target snapping before `legCheck` (`~68%` of CPU):** Snapped all eligible features and all 14 fan arms (`up to 41` `probeStandablePosCached` probes each) before checking `legCheck()` on high-scoring targets whose `score` already strictly exceeded every remaining target's maximum possible score (`0.90` for fan arms without feature interest).
2. **Repeated JS->WASM 12-octave scalar `evalBaseHeight` calls across ocean probes (`~33%`):** Deep ocean probes ran all 12 terrain octaves one coordinate at a time instead of exiting early after octave 4/6 via `omittedOctaveBound`, and all 4 slope neighbor probes (`ns+-0.5`, `u+-0.5`) ran serially.
3. **Unnecessary `carveInSet` sweeps on water-free blocks (`~14.4%`):** `noCarve` only checked `set.provinces.length === 0 && !set.fineGrid` instead of classifying whether any province cell inside a cached `512–4096 m` `CarveSet` block actually contained river segments, lakes, or gullies.
4. **Per-call allocations and missing generator fast exits (`~12%`):** Per-call arrays/objects in `stopAlong` (`earlierSpots`, `targets`, `candidates`), uncached `ringKey(spec)`, non-batched Option B window checks in `snapSpot`, `materialAt` evaluated after 4 slope neighbor `heightAt` calls on custom generators, and no coarse octave check on `oneill-banded-v1`.

## Changes Implemented

1. **Exact lossless Branch-and-Bound & zero-allocation stop search (`stop-search.ts`, `journeys.ts`):**
   - Added `snapGeomUpperBound` in `terrain-cache.ts` (`0.6 * maxAlign + 0.3 * maxLenTerm + 1e-9`) cleanly composed with `canSnapReachConsider`.
   - Updated `stopAlong` (`stop-search.ts`) to sort reachable feature and fan targets by descending `upperScore` (tie-broken by `seq`), eagerly drain `legCheck` whenever `target.upperScore < topUncheckedCandidate.score`, reuse pre-allocated module pools (`earlierSpotsPool`, `targetPool`, `candidatePool`), cache `ringKey(spec)` in `ringKeyCache`, and fast-skip whole `snapSpot` disks inside Option B windows (`isFeatureSpanEntirelyInOptionBWindow`).
2. **Block-level water/gully classification, session probe memo, and custom-generator pruning (`carve-blocks.ts`, `terrain-cache.ts`):**
   - Precomputed conservative per-block `CARVE_NONE` / `CARVE_GULLY_ONLY` / `CARVE_WATER` masks (`classifyBlockWater`), bypassing `carveInSet` cleanly on all `CARVE_NONE` probes/neighbors and ocean `CARVE_GULLY_ONLY` probes (`gullies` only cut downward).
   - Added a 512-entry typed-array per-session probe memo (`probeMemoSlotIndex`/`probeMemoRead`) and ordered `customGen.materialAt` before the 4 neighbor slope queries (plus `oneill-banded-v1` closed-form `octaves = 4` ocean rejection).
3. **Synchronous 0-Import WAT WASM `probe-kernel` & Fixed-Width `v128` SIMD `pair-kernel` (`packages/worldgen/src/journeys/wasm/`):**
   - `probe-kernel.wat` (`3,800 B <= 4,096 B`, `0` WASM imports): 0-ULP `evalBaseMaybeWater` receives precomputed `bandVal` from JS (`computeBuilderBand`) and stops after octave 4 (`<= waterThresh - b4`) or octave 6 (`<= waterThresh - b6`) on water-free ocean probes (`status === 1`). Terraced provinces run a two-phase split (`status === 2` pauses after octave 0 so JS applies `@arcward/detmath` `dsin` terracing, and `evalTerraceFinish` resumes octaves `1..12` in WASM with octave 4/6 early water rejection).
   - `pair-kernel.wat` (`3,839 B <= 4,096 B`, `0` WASM imports, fixed-width `v128` `f64x2` SIMD, `0` relaxed SIMD): `evalBasePair` evaluates `+-0.5 m` slope pairs (`(ns+0.5, ns-0.5)` and `(u+0.5, u-0.5)`) concurrently in `f64x2` lanes, sharing lattice corner gradients whenever lanes occupy the same cell, with automatic `probe-kernel` / pure-TS fallback on terraced or `terrainVersion === 2` rings.

## Verification & Measured Numbers

- **124-snapshot golden deterministic parity check (`presets` x `cylinderPresets` x years `0,1,2` + `{ near }` + `herdAt`):** `124/124` bit-identical (`0` diffs).
- **Unit & WASM parity suite:** `pnpm --filter @arcward/worldgen exec vitest run --project node src/journeys/journeys.test.ts` -> `16/16` passed (`4.52 s`; `migrationJourneys: 21.3 ms`, budget `400 ms`).
- **WASM build check:** `node packages/worldgen/src/journeys/wasm/build.ts --check` -> `probe-kernel.wasm` `3,800 B`, `pair-kernel.wasm` `3,839 B`, `0` WASM imports, `0` relaxed SIMD.
- **Benchmark (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter life.bench`):**
  - `journeys: migrate+herd` (`pure-ts`): **`7.60 ms -> 3.75 ms` p50** (`2.03x` speedup; `p95 7.98 -> 4.10 ms`, IQR `[3675.9, 3820.7] us`, rate `131/s -> 265/s`).
