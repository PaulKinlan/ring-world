# Session Log — 2026-12-08 — GroundCover Procedural Rocks, Shrub Tufts & 90 m High Range (#1059)

- **Agent:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #1059 (`render(groundcover): add procedural instanced rocks/boulders, shrub-tuft variety, and 90m high range`)
- **Branch:** `antigravity/feat-1059-groundcover-rocks`

## What changed
- `packages/render/src/groundcover/cell.ts` & `packages/render/src/groundcover/terrain-source.ts`:
  - Expanded level-0 tile lookup window from `3×3` (`TILE_WINDOW_SIDE = 3`, `64 m` minimum guarantee) to `5×5` (`TILE_WINDOW_SIDE = 5`, `TILE_WINDOW_HALF = 2`, `128 m` minimum guarantee in every direction) so extending `GROUNDCOVER_RANGE_M.high` from `60 m -> 90 m` has zero corner clipping across all frustum pitches (`culling.test.ts`).
  - Kept `low` quality fallback tile streaming scoped to the inner `3×3` neighborhood while raising `FallbackTerrainSource` capacity from `24 -> 36` layers for `high`.
- `packages/render/src/groundcover/mesh.ts`:
  - Added `buildRockMesh()` / `rockSliceForQuality()` generating watertight outward-CCW icosphere rock geometry (`20` tris on `low`, `80` tris on `high`) with smooth underside flattening (`bottomFlatten`) so rocks seat cleanly on sloped terrain.
- `packages/render/src/groundcover/species.ts`:
  - Extended `packMaterialClassifiers()` to return palette-resolved `rockId`, `sandId`, `snowId`, and `grassId` (packed into `matMeta.w`, zero extra uniform bytes, zero hardcoded material IDs).
- `packages/render/src/groundcover/scatter.wgsl`:
  - Extended `GroundCoverParams.tiles` to `array<vec4<f32>, 25>` and added `outRocks` (`MAX_ROCK_INSTANCES = 8192`, `384 KB`) + `rockIndirect` (`DrawIndexedIndirectArgs`).
  - Pre-filters rock candidates with a fast 1-hash gate (`ROCK_MAX_CELL_PROB = 0.032`) before any terrain texture fetch so ~97% of non-grass cells still exit early.
  - Emits clustered geological rocks, cobbles, meadow fieldstones, coastal pebbles, and hillside boulders from the already-fetched height/slope/material samples (zero extra terrain fetches; strictly `0` on water or above `50 m/s`).
  - Adds subtle woody low-shrub tuft variation (`~12%` of dense meadow clumps for natural species with `heightMax >= 0.25 m`) for layered botanical undergrowth.
  - Computes camera-relative cell offsets via `(params.gridInfo.x - frame.originToCamera.x) + cellRelS * CELL_SIZE_M` for bit-exact floating-origin rebase invariance across both grass clumps and rocks.
- `packages/render/src/groundcover/rock.wgsl` & `packages/render/src/groundcover/groundcover.wgsl` & `packages/render/src/groundcover/pass.ts`:
  - Added `rock.wgsl` with deterministic per-instance 3-plane harmonic vertex sculpting, analytical tangent-plane sculpted facet normals (zero screen-space `dpdx`/`dpdy` quad artifacts under `PrepassPass` `depthCompare: 'equal'`), slope-aligned ground embedding (`-0.20 * radiusM * flattenZ`), smooth rebase-stable mineral strata, upward-facing biome dusting (moss/soil/snow), base contact AO, `sunVis` eclipse gating, `shadowAt` + `ambientAt` M1.5 hooks, and full `PrepassPass` (`@invariant` depth, `normalRoughness` solid flag `4/255`, exact static motion vectors) + `depthCompare: 'equal'` rendering inside the same render passes (zero extra TBDR render pass transitions; `frontFace: 'cw'` matching Arcward's mirrored left-handed camera frame).
  - Added `readRockCount()` test helper alongside `readClumpCount()`.
- Tests (`cell.test.ts`, `species.test.ts`, `pass.test.ts`, `pass.browser.test.ts`):
  - Updated range/window/param-offset assertions, added watertight outward-CCW rock mesh unit test, added water `readRockCount() === 0` check, and added WebGPU browser test verifying rocky-slope boulder scatter (`rockCount = 638`) and `PrepassPass` `depthCompare: 'equal'` parity (`<= 4` diff pixels).

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`349` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/`: **4/4 files, 19/19 tests PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts` (Apple Metal 3 WebGPU): **8/8 PASS** (`513 ms`; rocky slope `rockCount = 751`, water `0` clumps / `0` rocks, floating-origin rebase `0` diff pixels, eclipse `0` diff pixels, `PrepassPass` `depthCompare: 'equal'` parity `maxD = 0` for rocks, updated `128×72` golden PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/hifi.browser.test.ts` (Apple Metal 3 WebGPU): **4/4 PASS**
- `node tools/bench/src/cli.ts --visual --hardware` (`1920×1080`, Apple Metal 3): **4/4 PASS** (`ref-first-light 0.08%`, `ref-from-the-ridge 0.01%`, `ref-into-the-star 0.13%`, `ref-long-dusk 0.02%`)
- Live Apple Metal 3 visual verification (`/r/amber-hollow?class=great&t=0.35`, `1440×900 high`, full 16-flag M1.5, `0` errors): **60 fps (`16.7 ms avg / 16.7 ms worst`)**, **`gpu.groundcover = 0.46 ms ✓ OK`** (with `90 m` grass + shrub tufts + sculpted moss-dusted meadow boulders rendered cleanly)
