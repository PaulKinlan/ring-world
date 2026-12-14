# 2026-12-14 — Keep mixed-shoreline water tiles off coarse/far-coarse shoreline cutouts (`Closes #6314`)

- **Branch:** `antigravity/fix-6314-water-shoreline-lod` (base: `origin/main` `bf5c17052`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/water/**`, `docs/log/2026-12-14-fix-6314-water-shoreline-lod.md`

## Problem & Baseline

Reported on `/r/ranlel-vospe-donpos/ba-bil/78.483,72.992?t=0.229&look=92.4,-36.9&class=small&terrainVersion=2` and reproduced live on Chromium Metal 3 (`q=high` and `q=low`):

- `lake=1` (`7-13 km` ahead along `+u`, `L4`/`L5` tiles, constant `waterSurface = 553.51 m`, `flatSurface === true`, `isAllWet === false`) shows giant `128-256 m` 90-degree axis-aligned rectangular shoreline cutouts.
- In `packages/render/src/water/shaders.ts` (`classifyWaterTileLod`, `drawWaterLitMesh`) and `packages/render/src/water/pass.ts`:
  - `classifyWaterTileLod` routed mixed-shoreline (`!isAllWet`) tiles with `flatSurface === true` directly to `WaterTileLod.FarCoarse` (stride-8 `8x8` mesh) beyond `1,800 m` on High (`>= 2,200 m` or `level >= 5` on Low), and `Coarse` (stride-4 `16x16`) beyond `900 m` / `L4` on Low (`3,500 m` / `L5` on High).
  - Outside prepass range (`!inPrepassRange`), `pass.ts` and `drawWaterLitMesh` also routed `midLitCount` onto `coarseIndexBuffer` (stride-4 `16x16`) with `gridStep = COARSE_WATER_GRID_STEP`.
  - Skipping samples on mixed shoreline tiles skips the 1-sample bank apron (`cov == 0, kind > 0`) and causes `water.wgsl` (`if (cov <= 0.0 && kindId == 0u)`) to collapse entire `64-256 m` quads into axis-aligned blocks.

## Progress

- Claimed `#6314`, opened draft PR, fixing shoreline LOD routing and verifying live Metal 3 benchmarks, exact-location screenshots, and visual refs.
