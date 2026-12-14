# 2026-12-14 — Keep mixed-shoreline water tiles off coarse/far-coarse grids (`Closes #6314`)

- **Branch:** `antigravity/fix-6314-water-shoreline-lod` (base: `origin/main` `bf5c17052`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/water/**`, `docs/log/2026-12-14-fix-6314-water-shoreline-lod.md`

## Problem & Root Cause

Reported at `/r/ranlel-vospe-donpos/ba-bil/78.483,72.992?t=0.229&look=92.4,-36.9&class=small&terrainVersion=2` and reproduced live on Apple Metal 3 Chromium (`q=high` and `q=low`):

- Looking along `+u`, `lake=1` (`7-13 km` ahead, `L4`/`L5` tiles, constant `waterSurface = 553.51 m`, `flatSurface === true`, `isAllWet === false`) rendered with `128-256 m` 90-degree axis-aligned rectangular shoreline cutouts.
- In `packages/render/src/water/shaders.ts` (`classifyWaterTileLod`, `drawWaterLitMesh`) and `packages/render/src/water/pass.ts`:
  - `classifyWaterTileLod` routed mixed-shoreline (`!isAllWet`) tiles with `flatSurface === true` directly onto `WaterTileLod.FarCoarse` (stride-8 `8x8` mesh) beyond `1,800 m` on High (`>= 2,200 m` or `level >= 5` on Low), and onto `WaterTileLod.Coarse` (stride-4 `16x16`) beyond `900 m` / `L4` on Low (`3,500 m` / `L5` on High).
  - Beyond `1,800 m` (`!inPrepassRange`), `pass.ts` and `drawWaterLitMesh` also collapsed `midLitCount` onto `coarseIndexBuffer` (stride-4 `16x16`) with `gridStep = COARSE_WATER_GRID_STEP`.
  - Sampling every 4th or 8th vertex on mixed-shoreline tiles skips the 1-sample shoreline apron (`cov == 0, kind > 0`) and triggers `water.wgsl` dry-vertex collapse (`cov <= 0.0 && kindId == 0u`), cutting out whole `64-256 m` rectangular blocks.

## Changes

- `packages/render/src/water/shaders.ts`:
  - Restricted `WaterTileLod.FarCoarse` (`8x8`) and `WaterTileLod.Coarse` (`16x16`) exclusively to `isAllWet` (`wetCount >= WATER_SAMPLE_COUNT`) open-water tiles where no shoreline apron exists inside the tile.
  - Kept all mixed-shoreline (`!isAllWet`) tiles on `NearFine` (`64x64`, `< 260 m` High / `< 128 m` Low) or `Mid` (`32x32`, `>= 260 m` High / `>= 128 m` Low), giving `4x` finer linear / `16x` finer quad area than `FarCoarse` across `L3-L5`.
  - Updated `drawWaterLitMesh` to accept both `nearLitCount` and `midLitCount`, coalescing `[nearPrepass + nearLitOnly]` on `indexBuffer` (`64x64`) and `[midPrepass + midLitOnly]` on `prepassMidIndexBuffer` (`32x32`) with zero extra draw calls.
- `packages/render/src/water/pass.ts`:
  - Added `#nearLitOnlyData` / `#preparedNearLitOnlyCount` so `!inPrepassRange` tiles stay on the exact `indexBuffer` or `prepassMidIndexBuffer` stride selected by `classifyWaterTileLod` (`gridStep` matches `lod` directly without the `!inPrepassRange` coarse override), and adjusted `#drawPrepassBatches` offsets cleanly (`2,388 <= 2,409` LOC cap).
- `packages/render/src/water/pass.test.ts`:
  - Added `#6314` unit coverage verifying `classifyWaterTileLod` never routes `!isAllWet` tiles to `Coarse` or `FarCoarse` across `L0..L5` (`50-10,000 m`), while preserving `isAllWet` `Coarse` / `FarCoarse` routing and verifying `WaterPass` draws distant `L4`/`L5` mixed-shoreline tiles on `prepassMidIndexBuffer` (`6,912` indices).

## Measurements (Apple Metal 3, `--headless --duration 6`)

| Scene | Run | `gpu.water` p50 / p95 (ms) | `gpu.resolve` p50 (ms) | `water / resolve` p50 | `gpu.frame` p50 / p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| `macbook-coastal-low` (`low`) | `origin/main` (`bf5c17052`) | `0.29 / 0.79` | `0.61` | `0.475` | `3.50 / 8.81` |
| `macbook-coastal-low` (`low`) | `Mid` shoreline fix (`L0-L5`) | `0.64 / 0.85` | `1.23` | `0.520` | `7.22 / 8.82` |
| `macbook-coastal-high` (`high`) | `origin/main` (`bf5c17052`) | `0.47 / 1.16` | `0.96` | `0.490` | `7.35 / 13.84` |
| `macbook-coastal-high` (`high`) | `Mid` shoreline fix (`L0-L5`) | `0.61 / 1.31` | `1.20` | `0.508` | `9.19 / 13.66` |
| `great-noon-walk` (`high`) | `origin/main` (`bf5c17052`) | `1.23 / 1.30` | `0.49` | `2.510` | `7.74 / 8.73` |
| `great-noon-walk` (`high`) | `Mid` shoreline fix (`L0-L5`) | `1.34 / 1.48` | `0.49` | `2.735` | `7.40 / 8.18` |

## Visual Verification & Checks

- Live Chromium/Metal 3 screenshots at `/r/ranlel-vospe-donpos/ba-bil/78.483,72.992?...&class=small&terrainVersion=2` confirm the 90-degree rectangular notches along `lake=1` (`7-13 km` along `+u`) and mountain coves are eliminated on both `q=high` and `q=low`.
- `pnpm exec biome check --write packages/render/src/water/` — PASS (`15` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/water/ src/device/pipeline-constants.test.ts src/waterfalls/` — PASS (`13/13` files, `94/94` tests).
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — PASS (`17/17` tests; `ref-from-the-ridge: 1.24%`, `ref-first-light: 0.02%`, `ref-into-the-ground: 1.36%`, `ref-high-day: 1.06%`, `ref-into-the-star: 0.17%`, `ref-long-dusk: 0.04%`, `ref-under-the-plate: 1.10%`).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` — run on final head.
