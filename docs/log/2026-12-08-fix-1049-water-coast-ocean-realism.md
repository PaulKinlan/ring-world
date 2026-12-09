# Log: Fix steep-cliff shoreline stair-steps, distant ocean swells, and tile cache capacity (`#1049`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** `#1049`
- **Branch:** `antigravity/fix-1049-water-coast-ocean-realism`

## What I did

Root-caused and fixed four high-impact water and coastline realism defects strictly inside `packages/render/src/water/**` (100% disjoint from `terrain/**`, `shadows/**`, `clouds/**`, `groundcover/**`, `micro-life/**`, `post/**`, and `apps/web/**`):

1. **Eliminated 90° rectangular stair-stepping on steep mountain/fjord coastlines (`packages/render/src/water/water.wgsl`):**
   - `packWaterTileData` encodes 1-ring dry shoreline bank aprons with `cov = 0` and `kind = neighborKind` (`1..4`), and far-dry non-apron vertices with `cov = 0, kind = 0, surf = bed - 20`.
   - Previously, `vs` collapsed vertices whenever `cov <= 0.0 && depthM < -12.0`, which destroyed 1-ring shoreline apron triangles along every coastal slope steeper than ~12 m per vertex cell (cutting giant 90° square stair-step notches right into mountain fjords).
   - Decoded `kindId` before the early dry-collapse check and changed the guard to `if (cov <= 0.0 && kindId == 0u)`, keeping 100% of 1-ring shoreline aprons intact while still collapsing all far-dry non-apron vertices before Gerstner/cylinder math.
   - Tightened `shoreAlpha` coverage fade in `fs` (`cov < 0.12`, `smoothstep(0.005, 0.12, cov)`) so gentle beaches stay continuous up to the `depthM == 0` contour.

2. **Kept mixed shoreline tiles on the exact `64×64` mesh (`packages/render/src/water/pass.ts`):**
   - Raised `COARSE_WATER_SHORELINE_MIN_LEVEL` (`3 -> 5`) and `COARSE_WATER_SHORELINE_DIST_M` (`512 -> 3500`) so mixed coastal tiles keep the exact `64×64` grid instead of dropping to stride-4 `16×16` (`32–128 m` blocky cutouts) at 512 m, while fully-wet open-ocean tiles (`wetCount >= WATER_SAMPLE_COUNT`) continue using the 16× cheaper stride-4 coarse batch at `level >= 2 || dist >= 96 m`.

3. **Added seamless `4096 m`-periodic distant ocean swells, reflection normals, GGX sun-glitter, and broken sea surf (`packages/render/src/water/water.wgsl`):**
   - Previously, Gerstner waves faded to `0` at `260 m` and `evaluateSurfaceDetail` / `evaluatePrepassWaterNormal` returned flat `(0,0,1)` + constant `foamNoise = 0.5` beyond `110 m` / `90 m`, turning all mid- and far-range seas into untextured flat mirrors.
   - Added `evaluateMacroSwell` (active only beyond `55 m`, so close-up views inside `55 m` stay bit-identical): two mipmapped octaves sampling the already-bound L1-cached `256×256` `rippleTex` at exact integer harmonics over the `4096 m` periodic detail domain (`4/4096` and 45°-rotated `1/4096`), giving zero-seam `16 m` and `45 m` rolling swells with zero moire out to `farFadeEndM`, plus a 1-fetch macro normal in `evaluatePrepassWaterNormal` so SSR/sky reflections break across swells.
   - Added distance-filtered GGX roughness broadening (`specRough`) beyond `90 m` for natural shimmering ocean sun-glitter paths, and gentle sea-only (`kindId == 1u`) distance-scaled broken coastal surf (`shoreMaxDepth` `0.72..1.85 m`, leaving inland lakes and rivers un-ringed).

4. **Matched `WaterPass` high-quality tile cache capacity to `TerrainPass` (`packages/render/src/water/tiles.ts`):**
   - Raised `waterCacheCapacity('high')` from `192` to `256` (clamped by `device.limits.maxTextureArrayLayers`) so high-altitude archipelago views do not evict active wet tiles inside `4.8 km`.

5. **Unit tests (`packages/render/src/water/{tiles,pass}.test.ts`):**
   - Updated the two `192 -> 256` capacity assertions and added a `#1049` regression test verifying `if (cov <= 0.0 && kindId == 0u)`, `evaluateMacroSwell`, `specRough`, `shoreMaxDepth`, and that mixed `level 3` sea shorelines stay in the fine `64×64` batch while fully-wet `level 3` ocean tiles use the coarse `16×16` batch.

## Verified Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`349` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: PASS (`3/3` files, `22/22` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: PASS (`3/3` tests on real Chromium WebGPU)
- Real Chrome Apple Metal 3 BEFORE/AFTER verification (`1280×720 high`, `0` console/page/GPU errors) across `kulnon-berosrus` steep fjord (`h=380 m`), `ref-from-the-ridge` (`h=1000 m`), and high-altitude archipelago (`h=1200 m`):
  - Steep mountain fjord 90° rectangular shoreline stair-steps completely eliminated.
  - Mid/far bays and open sea transformed from flat mirrors into rolling swells with shimmering sky reflections, sun-glitter, and broken coastal surf.
- `pnpm bench --visual --hardware`: **4/4 PASS** on Apple Metal 3 (`ref-first-light` 0.08%, `ref-from-the-ridge` 0.01%, `ref-into-the-star` 0.13%, `ref-long-dusk` 0.02%).

## Follow-up Note (Out of Scope for This PR)

- During high-altitude capture (`h=1200 m`), we confirmed that the remaining single square cutout right at the `4.8 km` edge and the `4.8–5.52 km` circular water cutoff ring are caused by `apps/web/src/integration/worldgen-link.ts` (`WATER_MAX_TILE_LEVEL = 4` skipping `level 5` tiles whose near corner falls inside `WATER_SUPPRESS_FLAT_BEFORE_M = 4800`). Kept `worldgen-link.ts` untouched here to stay 100% disjoint from open PR `#1047`; ready for a clean follow-up once `#1047` merges.
