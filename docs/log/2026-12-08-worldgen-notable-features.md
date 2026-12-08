# Worldgen Notable Features (`#458`)

**Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`  
**Date:** `2026-12-08`  
**Task:** `docs/tasks/worldgen-notable-features.md` (GitHub `#458`, Wave 6 critical-path, M1.6)  
**Branch:** `antigravity/worldgen-notable-features-458`

## Staging & Contract Status

- Upstream contract `#456` (`PR #466`, `contract-explore` in `packages/core`) was still open on `main` when starting `#458`. Per `AGENTS.md` ("Being expansive and unblocking progress") and coordination `#917`/`#923`, staged in parallel with an isolated local mirror (`packages/worldgen/src/features/contract.ts`) matching `PR #466`'s exact wire shapes (`Feature`, `FeatureKind`, `FEATURE_KIND_IDS`, `SectorFeatures`, `GenSectorFeaturesJob`, `SectorFeaturesResult`, `EXPLORE_BUDGETS`). Will swap directly to `@arcward/core` imports once `PR #466` merges to `main`, keeping the PR as a **draft** (`Refs #458`) until `#456` lands and is swapped cleanly.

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
  - `sectorFeatures (small sec(6,0))`: `warmWater = 4.79 ms` (`coldWater = 77.45 ms` including lazy `water/carve` province init across ~14 untouched provinces)
  - `sectorFeatures (great sec(41454,-58))`: `coldWater = 18.14 ms`, `warmWater = 4.64 ms` (note: an earlier run under concurrent test CPU load measured `coldWater = 34.81 ms` / `warmWater = 137.28 ms`; standalone clean run `4.64 ms` warm / `18.14 ms` cold)
  - `featuresNear` warm lookup: `1.623–1.690 us` (vs `20 us` budget)
- **Chromium (`src/features/worker.browser.test.ts`):**
  - `sectorFeatures (small sec(0,-1))`: `38.71 ms` cold (`14` features)
  - `sectorFeatures (great sec(0,-68))`: `15.58 ms` cold (`16` features)
  - `featuresNear`: `2.145 us` (`small`), `1.780 us` (`great`)

### Workbench Screenshots

Small ring (`small`, `workbench-small-s1`, sector `(0, 0)`, `262.1 × 262.1 km`, `9` sector landmarks + clickable `250 m` walking probe):
![Notable features workbench — small ring](./2026-12-08-worldgen-notable-features/workbench-small.png)

Great ring (`great`, `workbench-great-s1`, dry sector `(3860, 44)`, `9961.5 × 9961.5 km`, `13` sector landmarks across all 5 landform kinds):
![Notable features workbench — great ring](./2026-12-08-worldgen-notable-features/workbench-great.png)

## Verification

- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen lint`: pass (`biome check .`, 101 files, 0 errors/warnings)
- `pnpm --filter @arcward/worldgen typecheck`: pass (`tsc --noEmit`)
- `pnpm --filter @arcward/web lint`: pass (`biome check .`, 78 files, 0 errors/warnings)
- `pnpm --filter @arcward/web typecheck` + `vite build`: pass
- `pnpm --filter @arcward/worldgen exec vitest run src/features/features.test.ts src/index.test.ts src/terrain/worker.test.ts`: **3/3 files, 13/13 tests pass**
- `pnpm --filter @arcward/worldgen exec vitest run src/features/worker.browser.test.ts`: **2/2 tests pass** (Chromium)
- `pnpm --filter @arcward/web exec vitest run src/flags/worldgen-notable-features.test.ts`: **2/2 tests pass** (Node)
- `pnpm --filter @arcward/web exec vitest run src/flags/worldgen-notable-features.browser.test.ts`: **1/1 test pass** (Chromium)
