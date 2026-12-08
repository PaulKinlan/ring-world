# Worldgen Notable Features (`#458`)

**Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`  
**Date:** `2026-12-08`  
**Task:** `docs/tasks/worldgen-notable-features.md` (GitHub `#458`, Wave 6 critical-path, M1.6)  
**Branch:** `antigravity/worldgen-notable-features-458`

## Staging & Contract Status

- Initially staged in parallel with an isolated local mirror (`contract.ts`) while `#456` (`PR #466`) was awaiting merge. Once `PR #466` merged onto `main` (`7014306`), merged `origin/main` cleanly (`ae0d2ba`), deleted `packages/worldgen/src/features/contract.ts`, and switched all feature types, `FEATURE_KIND_IDS`, `GenJob`/`GenResult` pairings, and `BUDGETS` (`sectorFeaturesMs: 30`, `featureLookupUs: 20`) to direct `@arcward/core` imports across `packages/worldgen` and `apps/web/src/flags/worldgen-notable-features.ts`.

## What Was Built

1. **Terrain probing & scoring (`packages/worldgen/src/features/probe.ts`)**
   - Pure deterministic arithmetic using `@arcward/detmath` and `@arcward/rng` (verified via `node tools/check/src/cli.ts`).
   - Standability verification: ground must sit above sea level (`h > ctx.waterLevelM + 0.08`), not be submerged under carved rivers/lakes (`groundAndWaterAt`), lie inside rim safety margin (`|u| <= ctx.halfWidthM - 2`), and keep central-difference slope (`eps = 0.5 m`) `<= 0.88` (margin under player controller's `45 deg` / `1.0` walkable slope limit). Pre-filters candidates on base terrain (`evalBaseHeightNormalised`) before triggering lazy `water/carve` province initialization.
   - **Eye-at-1.7m vista sightlines (`evalVistaEye17`)**: evaluates horizon obstruction angles across azimuths `(h(d) + (d * cos(a))^2 / (2R) - (h0 + 1.7)) / d`, scoring far-ground drop sweep and clear `±s` sightlines toward the overhead ring arch.
   - **Landform classification & scoring (`analyseStencil`)**: classifies `peak`, `ridge`, `canyon`, `basin`, and `vista` via discrete 2x2 Hessian curvature + local prominence, combining normalized relief prominence, surface material/slope contrast (`classifyMaterial`), province-conditioned rarity, and vista clarity into `[0, 1]` scores (`sizeM` arrival radius, deterministic uint32 `nameSeed`).

2. **Sector scale (`packages/worldgen/src/features/sector.ts`)**
   - Uses `sectorSizeM(ctx.spec)` and exact sector bounds (`docs/decisions/2026-12-08-sector-grid-geometry.md`) without ever inspecting `spec.ringClass`.
   - Sizes an adaptive coarse lattice (`nx × ny`, ~1,500 coarse `evalBaseHeightNormalised` nodes) strictly from `(lenS, lenU)` aspect ratio and grid step octave count, selects top diverse landform buckets (`peak`, `ridge`, `canyon`, `basin`, `vista`), snaps and verifies standability at `TERRAIN_OCTAVES = 12`, applies sector-local rarity boost, deduplicates close clusters (`120 m`), sorts best-first by descending `score`, and assigns unique stable ids (`1..N`).
   - Per-`RingContext` `WeakMap` cache stores immutable `SectorFeatures`; zero dependency on neighbouring sector calls.

3. **Walking scale & `featuresNear` (`packages/worldgen/src/features/walking.ts`)**
   - `256 m` (`WALK_CELL_M = 256`, exact divisor of `CIRC_QUANTUM_M = 65_536`) jittered cells generated strictly on demand per cell with bounded LRU caching (`4096` cells per `RingContext`), quadratic coastal/cliff quadrant fallback inside the cell, and injective sector-relative ids (`1_000_000 + localCu * 40_960 + localCs`) guaranteed never to collide with sector-scale ids (`1..24`).
   - `featuresNear(ctx, pos, radiusM)` wraps across the `s = 0` ring seam cleanly and merges sector-scale landmarks + walking cells within `radiusM`, sorted descending by `score`.

4. **Worker job & exports (`packages/worldgen/src/features/{job.ts,index.ts}`, `packages/worldgen/src/index.ts`)**
   - Added auto-discovered `genSectorFeatures` handler (`import.meta.glob('./**/job.ts')` in `packages/worldgen/src/worker.ts`, zero edits needed to `worker.ts`) and exported `sectorFeatures`, `featuresNear`, `sectorBoundsFor`, and feature contract types from `packages/worldgen/src/index.ts`.

5. **Workbench (`packages/worldgen/workbench/features.html`)**
   - Top-down sector map showing hypsometric + hillshaded elevation, color-coded markers + non-overlapping rank/kind/score labels, arrival radii, clickable `250 m` walking-scale probe ring, ring-class & seed sliders, sector `(i, j)` controls, score filter, and ranked inspector table.

6. **Feature flag (`apps/web/src/flags/worldgen-notable-features.ts`)**
   - Dynamically imports `@arcward/worldgen` only when `?flags=worldgen-notable-features` is set, projecting vertical `14 m` debug posts and score/distance labels over nearby features (`<= 320 m`) in the live frame without modifying `packages/render` or the default bundle.

## Measurements

### Density rule (Node Vitest `src/features/features.test.ts`, 40 dry walkable points per ring class = 200 total)

| Preset | Covered within `250 m` | Rate | Requirement |
| --- | --- | --- | --- |
| `small` | `40 / 40` | `100.0%` | `>= 95%` |
| `tuned` | `40 / 40` | `100.0%` | `>= 95%` |
| `orbital` | `40 / 40` | `100.0%` | `>= 95%` |
| `bishop` | `40 / 40` | `100.0%` | `>= 95%` |
| `great` | `40 / 40` | `100.0%` | `>= 95%` |
| **Total** | **`200 / 200`** | **`100.0%`** | **`>= 95%`** |

Every returned feature passed `h > waterLevelM`, river/lake clearance (`waterAt`), and `centralSlopeAt(eps = 0.5 m) <= 1.0`.

### Performance (Apple M-series macOS, budgets `sectorFeaturesMs = 30 ms`, `featureLookupUs = 20 us`)

- **Node (`src/features/features.test.ts`):**
  - `sectorFeatures (small sec(6,0))`: `warmWater = 4.48 ms` (`bestOf(4)`, `coldWater = 73.92 ms` including lazy `water/carve` province init across untouched provinces)
  - `sectorFeatures (great sec(41454,-58))`: `warmWater = 14.22 ms` (`bestOf(4)`, `coldWater = 30.47 ms`; earlier clean `473e05a` run `14.77 ms`)
  - `featuresNear` warm lookup: `1.769 us` (`bestOf(4)`, vs `20 us` budget)
- **Chromium (`src/features/worker.browser.test.ts`):**
  - `sectorFeatures (small sec(0,-1))`: `warmWater = 1.37 ms`, `coldWater = 15.15 ms` (`14` features)
  - `sectorFeatures (great sec(0,-68))`: `warmWater = 5.16 ms`, `coldWater = 9.92 ms` (`16` features)
  - `featuresNear`: `1.975 us` (`small`), `1.570 us` (`great`)

### Workbench Screenshots

Small ring (`small`, `workbench-small-s1`, sector `(0, 0)`, `262.1 × 262.1 km`, `9` sector landmarks + clickable `250 m` walking probe):
![Notable features workbench — small ring](./2026-12-08-worldgen-notable-features/workbench-small.png)

Great ring (`great`, `workbench-great-s1`, dry sector `(3860, 44)`, `9961.5 × 9961.5 km`, `13` sector landmarks across all 5 landform kinds):
![Notable features workbench — great ring](./2026-12-08-worldgen-notable-features/workbench-great.png)

### Round-2 Copilot Review Fixes

- **`packages/worldgen/src/features/walking.ts` (`PRRT_kwDOWKvz287BTbRj`, `PRRT_kwDOWKvz287BTbSP`):**
  - Split `[absPos - radiusM, absPos + radiusM]` against `[0, C)` (`addClampedSectors`) before dividing by `sectorSizeM` so queries near `s = 0` on rings whose final sector is shorter than `S` bridge cleanly into sector `0` instead of wrapping to invalid/wrong sector indices.
  - Clamped walking cell row scan `[minCu, maxCu]` to ring half-width bounds, gated cell-skip only when the angular span is strictly smaller than the ring, and deduplicated walking grid cells by wrapped cell coordinates `walkCacheKey(cache, wx, cy)` instead of sector-local `feat.id` so nearby sectors cannot collide.
  - Added regression assertions in `packages/worldgen/src/features/features.test.ts` (`shortC = tunedS + 262_144`).
- **`packages/worldgen/workbench/features.html` (`PRRT_kwDOWKvz287BTbTJ`):**
  - Saved initial `?i=` / `?j=` URL parameters (`pendingUrlI`, `pendingUrlJ`) and applied them inside `render()` after dynamically updating `secI.max`, `secJ.min`, and `secJ.max`. Verified via Playwright on `?class=great&seed=1&i=3860&j=44` (`secI=3860`, `secJ=44`, `13/13` features, clean clamp to `(119, 1)` on switch to `small`, `0` browser errors).

## Verification

- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen lint`: pass (`biome check .`, 104 files, 0 errors/warnings)
- `pnpm --filter @arcward/worldgen typecheck`: pass (`tsc --noEmit`)
- `pnpm --filter @arcward/web lint`: pass (`biome check .`, 84 files, 0 errors/warnings)
- `pnpm --filter @arcward/web typecheck` + `vite build`: pass (`240ms`)
- `pnpm --filter @arcward/worldgen exec vitest run src/features/features.test.ts src/index.test.ts src/terrain/worker.test.ts`: **3/3 files, 13/13 tests pass** (`200/200` `100.0%` 250 m density)
- `pnpm --filter @arcward/worldgen exec vitest run src/features/worker.browser.test.ts`: **2/2 tests pass** (Chromium)
- `pnpm --filter @arcward/web exec vitest run src/flags/worldgen-notable-features.test.ts`: **2/2 tests pass** (Node)
- `pnpm --filter @arcward/web exec vitest run src/flags/worldgen-notable-features.browser.test.ts`: **1/1 test pass** (Chromium)
- Playwright `workbench/features.html?class=great&seed=1&i=3860&j=44`: pass (`secI=3860`, `secJ=44`, `13` rows, `#hover` readout verified, `0` console/page errors)
