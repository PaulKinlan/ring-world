# Session log — Issue #1632: TerrainPass.prepass() Apple Metal 3 optimization (`Refs #794`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-1632-terrain-prepass` (base merged with `origin/main@48ea3c88`)
- **Issue:** `Closes #1632`, `Refs #794`
- **Owned files changed:** `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/pass-lifecycle.test.ts`, `docs/log/2026-12-09-perf-1632-terrain-prepass.md`

## Root Cause & Findings

1. **Consumer audit across `packages/render/src/`:** Whole-codebase inspection confirmed how `prepass` outputs (`normalRoughness`, `motion`) are consumed:
   - `ambient/gtao.wgsl`: reads `normalRoughness.rg` only when `linZ < 220 m` (early-outs beyond `220 m`).
   - `shadows/contact.wgsl`: reads `normalRoughness.rg` & `.a` only within `45 m`.
   - `reflections/ssr.wgsl`: skips pixels where `nr.a <= 0.01`; terrain writes `1.0 / 255.0` (`~0.00392`) for land and `2.0 / 255.0` (`~0.00784`) for coastal flat water, so terrain never uses prepass `roughness` (`normalRoughness.b`) or terrain pixel normals beyond `220 m`.
2. **Prepass tile / fragment waste on `high` quality:** Node inspection of `selectTiles` showed ~231–258 visible tiles per high-quality frame, with only ~26–28 overlapping `< 260 m` while ~171–183 drew with full `65x65` indices and ran the heavy `fsPrepass` shader (`materialTex`, `slopeTex`, parent morph blending, `dpdx`/`dpdy`, `evaluateTerrainSurfacePrepassGrad`) on every distant pixel.
3. **Why `r4` WGSL dynamic branching was discarded:** An experimental pass (`terrain.wgsl` `bx == 0.0` / `by == 0.0` 2-tap `sampleHeight` + `terrain-material.wgsl` `multiLayer` `needHeight` skip) regressed Metal 3 `high-day-surf` (`gpu.prepass` `1.158 -> 1.350 -> 1.296 ms`, p95 `1.279 -> 1.833 -> 1.798 ms`) due to warp divergence and increased `ref-into-the-ground` A/B pixel delta vs `origin/main` (`0.0086% -> 0.3978%`). Reverting `terrain.wgsl` and `terrain-material.wgsl` kept the PR clean inside `pass.ts` + `pass-lifecycle.test.ts` with stronger performance and near-exact visual parity.

## Changes Implemented

- **`packages/render/src/terrain/pass.ts`:**
  - Added dedicated slim prepass pipeline `#prepassFarPipeline` (`terrain.prepass.far`, `vsPrepassFar` / `fsPrepassFar` with 6-float `PrepassFarVOut`: `prevClip`, `cylCosSin`), skipping `materialTex`, `slopeTex`, parent tile taps, `dpdx`/`dpdy`, and surface normal synthesis for tiles outside 2D horizontal distance `PREPASS_NEAR_RADIUS_M = 226` m (`PREPASS_NEAR_RADIUS_SQ`).
  - Partitioned `#prepareDraws` into `#nearFineDraws`, `#farFineDraws`, `#nearCoarseDraws`, and `#farCoarseDraws` (wrap-safe `deltaAlong` distance `< PREPASS_NEAR_RADIUS_SQ`) while keeping unified `terrain.equal` / `terrain` main-pass draws unchanged, and wired contiguous instanced draws across `terrain.prepass` and `terrain.prepass.far` in `#drawGeometry`.
  - Updated `fsPrepass` (near pipeline) to hoist `surfacesOn` uniform-flow `surfDx`/`surfDy` derivatives (`vec2`), add an early-out at `dist2 >= 225.0 * 225.0` before texture taps, skip `materialTex` when `!surfacesOn`, and use `closeShoreWater` directly inside `< 225 m` (below the 1,800–3,500 m contour transition), trimming `PrepassVOut` (`cylAndMorph: vec3<f32>`, `waterState: vec2<f32>`).
  - Lowered `COARSE_MESH_MIN_LEVEL_HIGH` from `9` to `6` (`COARSE_MESH_MIN_LEVEL_LOW = 3` untouched), switching distant `>= 8 km` tiles (levels 6+) on `high` quality to the `33x33` stride-2 coarse index buffer while preserving `65x65` geometry on levels `0..5` (up to 4 km tiles).
- **`packages/render/src/terrain/pass-lifecycle.test.ts`:**
  - Extended `makeMockDevice` to retain pipeline labels and added a unit/lifecycle test (`routes near (<226m) vs far (>=226m) prepass tiles cleanly across terrain.prepass and terrain.prepass.far while preserving unified terrain.equal draws (#1632)`).

## Measurements — Apple Metal 3 (`1920x1080`, `high`, `Chrome 159.0.8154.6`, unquantized, `errs=0`)

Measured with `probe-1632` (1.5s capture per scene, WebGPU timestamp queries) comparing `origin/main` (`a116f4e4`) vs final `pass.ts`-only tree (atop `origin/main@48ea3c88`):

| Scene | `gpu.prepass` before (p50 / p95 ms) | `gpu.prepass` after (p50 / p95 ms) | Delta (p50 / p95) | `gpu.terrain` before -> after (p50 / p95 ms) | Errors |
| --- | --- | --- | --- | --- | --- |
| `into-empty` | `0.235 / 0.720` | `0.117 / 1.054` | `-50.2% / +46.4%` | `- -> -` | `0` |
| `into-nosurf` (Terrain, `no-surfaces`) | `1.366 / 1.844` | `0.574 / 0.684` | **`-58.0% / -62.9%`** | `1.674/2.276 -> 1.195/1.489` | `0` |
| `into-surf` (Terrain, surfaces on) | `1.295 / 1.749` | `0.950 / 1.359` | `-26.6% / -22.3%` | `2.592/3.764 -> 2.990/5.093` | `0` |
| `into-full` | `1.702 / 1.950` | `1.175 / 1.576` | `-31.0% / -19.2%` | `2.488/2.633 -> 2.459/3.503` | `0` |
| `high-day-surf` | `2.014 / 2.627` | `1.159 / 1.249` | **`-42.5% / -52.5%`** | `1.651/1.839 -> 1.466/1.622` | `0` |
| `noon-walk-high` | `1.455 / 1.746` | `0.782 / 0.997` | **`-46.3% / -42.9%`** | `1.566/2.148 -> 1.421/1.680` | `0` |
| `under-plate-high` | `1.562 / 1.625` | `1.081 / 1.319` | `-30.8% / -18.8%` | `1.570/1.749 -> 1.609/1.957` | `0` |

## Hardware Visual Baselines (`tools/bench/visual/cli.ts --hardware`, `1920x1080`, `apple · metal-3`)

- `ref-from-the-ridge`: **PASS** `0.65%` changed (`13,516 / 2,073,600 px`, mean Δ=`0.42`)
- `ref-high-day`: **PASS** `0.56%` changed (`11,539 / 2,073,600 px`, mean Δ=`1.14`)
- `ref-under-the-plate`: **PASS** `0.26%` changed (`5,362 / 2,073,600 px`, mean Δ=`1.33`)
- `ref-into-the-ground`: `3.19%` changed (`66,120 / 2,073,600 px`, mean Δ=`4.01`) vs the stale `#1447` (`37bd0f72`) baseline — `origin/main@48ea3c88` itself reports `3.23%` (`66,889 / 2,073,600 px`, mean Δ=`4.09`) on that scene following `#1615` steep-wall pruning. Direct A/B pixel comparison (`compareRgba`) of this branch's `ref-into-the-ground` capture vs `origin/main@48ea3c88` measured **`0.0103%`** (`213 / 2,073,600 px`, `meanAbsDiff = 0.7526`, `maxChannelDiff = 84`).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts src/terrain/materials/materials.browser.test.ts src/terrain/ocean-seam.browser.test.ts src/terrain/queue.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts src/terrain/water-glint.browser.test.ts`: **6/6 files (27/27 tests) PASS** (`10.00s`)
- `pnpm exec biome check packages/render/src/terrain/ docs/log/2026-12-09-perf-1632-terrain-prepass.md`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`
- `pnpm --filter @arcward/web run build`
- `pnpm turbo run typecheck lint --affected`
