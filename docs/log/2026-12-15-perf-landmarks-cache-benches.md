# Log: Cache `heroLandmarksNear` cells and add bare-boot `bench:logic` suites (#6569)

- **Issue:** #6569 (`found`, `perf`, `size-S`, refs `#5374`, `#5376`)
- **PR:** #6571
- **Branch:** `antigravity/perf-landmarks-cache-benches`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`a544d1a3d`)
- **Constraint check:** pure TS only (`0` new `.wasm` files), zero public API changes (`packages/worldgen/src/landmarks/public.ts` untouched), zero `packages/core` / `pnpm-lock.yaml` / `package.json` / `features/**` edits, zero Chromium launched during Stage 1 (`--browser=none`).

## 1. Per-context cell cache (`packages/worldgen/src/landmarks/index.ts`, `453` LOC)

`heroLandmarksNear` is invoked up to 4 times on bare `/` boot (`apps/web/src/integration/arrival-sightline.ts` widens `2,400 -> 6,000 -> 12,000 m`, clamped internally to `HERO_LANDMARK_MAX_QUERY_RADIUS_M = 8,000 m`, followed by `apps/web/src/first-light/targets.ts`), plus `lore-decoder/site-scan.ts` and `ring-atlas/journey-env.ts`. Previously it had no cache and re-ran `groundAndWaterAt` + `4x heightAt` for every spawn-passing `768 m` cell on each call.

Changes:
- Added a `WeakMap<RingContext, HeroLandmarkCache>` matching `walking.ts` discipline (`HERO_LANDMARK_CELL_CACHE_LIMIT = 4_096`, oldest-entry eviction at capacity, LRU promotion only when `cells.size > HERO_LANDMARK_CELL_CACHE_LIMIT >> 1` to avoid Map-mutation churn on warm queries).
- Cached derived per-context constants (`cellsAround`, `actualCellS`, `seedU32`, `maxAllowedH`, `halfSafeW`, `cylScale`, `bandPairs`, `phasePad`, `minGroundH`, `overlookMaxH`) once per `RingContext`.
- Inserted into `cells` **only** after the cheap pure-arithmetic pre-filters (`spawnU < 0.24`, `|worldU| <= halfSafeW`, O'Neill Option B skylight exclusion, and `horizSq <= maxRadiusSq`), so empty/out-of-bounds/window/outside-disk cells never pollute the cache. Terrain/water/slope/ridge rejections store `null` so rejected cells are not re-evaluated.
- Packed cell keys as signed safe integers `cu * cellsAround + cs` (for `cu` in `[-1_000_000, 1_000_000)`, `0 <= cs < cellsAround`, `cellsAround <= 4_294_967_296`, max `|key| ~ 4.29e15 <= Number.MAX_SAFE_INTEGER`), keeping equatorial keys in Smi range with zero collision and falling back to `` `${cs}:${cu}` `` outside that range.
- Returned fresh `HeroLandmarkSite` and `pos` object literals on every hit with `distanceM` freshly computed from the caller's query `pos` via `dsqrt`, isolating cached state from caller mutation. Lazily allocated `waterScratch` only on cache misses.
- Added exact `noWrap` inner-loop indexing (matching `walking.ts`), hoisted `rowSpawnSeed` (bitwise XOR is associative), avoided unnecessary `floorMod` calls when `0 < rawWorldS < C` or `|toAbsS - fromAbsS| < C`, and guarded `bandPairs > 0 && Number.isFinite(worldS)` identically to `isWorldSInOneillWindow`.
- Exported `HERO_LANDMARK_CELL_CACHE_LIMIT`, `clearHeroLandmarkCacheForTest`, and `heroLandmarkCacheSizeForTest` from `landmarks/index.ts` only (not `public.ts`).

## 2. New bare-boot `bench:logic` suites

Added three auto-discovered Vitest 5 logic benchmark suites (`discoverLogicSuites`: `32 -> 35` suites, `+11` tasks, `+2` A/B pairs; `features.bench.ts` untouched):
- `packages/worldgen/src/landmarks/landmarks.bench.ts` (`81` LOC): `heroLandmarksNear` at `2400m`, `6000m`, `8000m`, widening `2.4k -> 6k -> 12k` (warm), and widening `2.4k -> 6k -> 12k` (`cold-cells`, clearing only the landmark cell cache while keeping `provinceCarve` warm) on `amber-hollow` (`presets.small`, bare `/` default preset).
- `packages/worldgen/src/models/models.bench.ts` (`112` LOC): `modelSitesFor` at `L2` (`MODEL_SITE_TILE_LEVEL = 2`, `wrecked` condition) for a single populated tile and a `5x5` arrival neighbourhood, paired `pure-ts` FIRST vs `wasm` (`Design 70`) with full `5x5` equality assertion and `finally` reset of `setForceSitesTsFallback(false)`.
- `packages/worldgen/src/vista-hunts/vista-hunts.bench.ts` (`57` LOC): `vistaHunt(warm-ctx)` and `vistaFacts+vistaHolds` (pure-TS, using `testLight`) on `amber-hollow` (`presets.small`) with `vistaHolds === true` assertion.

## 3. Unit tests (`packages/worldgen/src/landmarks/landmarks.test.ts`, `380` LOC)

Added three deterministic tests (`8/8` passing in `400 ms`):
1. `Object.is` bit-exact parity (cached vs freshly created `RingContext`) across `2.4k -> 6k -> 12k -> 8k` widening, shifted overlapping anchors, seam wrap (`maxTs0 - 1`), and O'Neill Option B banded cylinders (`amber-hollow`, `bishop`, `bandedCylinder`), plus monotonicity and bounded cell count (`< 600` across 3 anchors, confirming empty cells are excluded).
2. Distinct `RingContext` isolation (same spec and different seeds), per-context `clearHeroLandmarkCacheForTest` isolation, caller mutation immunity (`site.pos.h` and `site.scale`), and negative-entry caching on a flooded (`oceanFraction: 1`) ring.
3. Cache bound and eviction parity on `small` ring scanning disjoint `8_000 m` disks `20` queries past `HERO_LANDMARK_CELL_CACHE_LIMIT` (`4_096`), asserting `size <= 4_096` throughout and bit-exact re-querying of the earliest populated anchor after eviction.

## 4. Measurements

### `bench:logic` (Apple Silicon, `CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --filter "worldgen/src/landmarks,worldgen/src/models,worldgen/src/vista-hunts"`)

**Before (`119597038`, uncached `landmarks/index.ts`, `2/3` suites — `vista-hunts.bench.ts` fixed to Vitest 5 `bench(name, opts, fn)` after baseline) vs. After (`3/3` suites, `11` tasks, `2` pairs, `0` parity failures):**

| Benchmark | Variant | Before p50 (µs) | After p50 (µs) | p50 Speedup | Before mean (µs) | After mean (µs) | mean Speedup |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `heroLandmarksNear(2400m warm)` | `pure-ts` | `100.500` | `0.542` | **`185.4x`** | `149.923` | `0.663` | **`226.1x`** |
| `heroLandmarksNear(6000m warm)` | `pure-ts` | `693.021` | `1.750` | **`396.0x`** | `839.564` | `1.808` | **`464.4x`** |
| `heroLandmarksNear(8000m warm)` | `pure-ts` | `1,212.229` | `3.208` | **`377.9x`** | `1,278.865` | `3.515` | **`363.8x`** |
| `heroLandmarksNear(widen 2.4k->6k->12k warm)` | `pure-ts` | `1,813.542` | `5.584` | **`324.8x`** | `1,943.200` | `5.681` | **`342.1x`** |
| `heroLandmarksNear(widen 2.4k->6k->12k cold-cells)` | `pure-ts` | `1,813.542` *(uncached widen)* | `798.916` | **`2.27x`** | `1,943.200` | `809.865` | **`2.40x`** |
| `modelSitesFor(L2 populated)` | `pure-ts` | `9.708` | `9.541` | `1.0x` | `11.161` | `10.009` | `1.1x` |
| `modelSitesFor(L2 populated)` | `wasm` | `4.291` | `4.208` | `1.0x` | `4.926` | `4.332` | `1.1x` |
| `modelSitesFor(L2 5x5)` | `pure-ts` | `157.209` | `154.541` | `1.0x` | `167.848` | `155.415` | `1.1x` |
| `modelSitesFor(L2 5x5)` | `wasm` | `29.750` | `29.292` | `1.0x` | `32.186` | `29.426` | `1.1x` |
| `vistaHunt(warm-ctx)` | `pure-ts` | n/a | `196.792` | new | n/a | `200.288` | new |
| `vistaFacts+vistaHolds` | `pure-ts` | n/a | `2.041` | new | n/a | `2.053` | new |

- Note on the warm `bench:logic` speedup: caching alone cut `2400m / 6000m / 8000m / widen` to `10.33 / 30.13 / 45.75 / 91.17 µs` p50 (`9.7x–26.5x`), and eliminating per-cell `floorMod` import-getter calls (`noWrap` + bounded `shortestDeltaS`) plus using Smi-centered `cu * cellsAround + cs` keys brought them to `0.542 / 1.750 / 3.208 / 5.584 µs` p50 (`185x–396x`, with part of the second jump reflecting Vitest SSR module-getter removal in addition to real V8 `%` / `HeapNumber` avoidance).
- In `landmarks.test.ts` (`measureBudget` on `great` ring, `2,400 m`), warm query time measured `raw=0.0056 ms`, `norm=0.0047 ms` (vs `0.5 ms` budget).
- New `models` A/B pairs (final run, `0` parity failures): `modelSitesFor(L2 5x5)` `5.28x` `WASM_WINS` (`154.54` vs `29.29 µs` p50, no overlap); `modelSitesFor(L2 populated)` `2.27x` `WASM_WINS` (`9.54` vs `4.21 µs` p50, no overlap).
