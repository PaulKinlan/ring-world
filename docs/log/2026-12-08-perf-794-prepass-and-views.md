# 2026-12-08 — `gpu.prepass` optimization and Views 6–7 reference scenes (`#794`)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#794` (`perf(render,bench): unclaimed Metal 3 budget misses (gpu.prepass 1.28-2.06 ms vs 0.40 ms, gpu.sky-delighters dusk 1.25-1.52 ms) and missing Views 6-7 ref scenes`; companion `sky-delighters` slice landed in PR `#796`)
- **Branch:** `antigravity/perf-794-prepass-and-views`

## What changed

### 1. `gpu.prepass` TBDR / shader / culling optimizations (`packages/render/src/`)
1. **3-phase TBDR HSR/Hi-Z opaque scheduling & empty-pass skip (`prepass/pass.ts`, `frame/hifi-hooks.ts`, `prepass/pass.test.ts`):**
   - Added render-internal optional hints `hasPrepassWork?: boolean` and `prepassHasDiscard?: boolean` on `FrameHookPass` (zero `@arcward/core` contract change).
   - Scheduled `prepass.opaque` in three phases: (a) non-discard foreground (`groundcover`, `digging`) fills near reversed-Z depth first so TBDR HSR rejects occluded terrain fragments, (b) non-discard base geometry (`terrain`) fills full horizon depth next, and (c) `discard`-using passes (`trees` dithered fades & impostors) run last against full terrain+grass Hi-Z.
   - Skips passes reporting `hasPrepassWork === false` (avoiding empty `prepass.waterSurface` render passes on dry frames while preserving the single clear pass via `#waterSurfaceDirty` when water disappears).
2. **Lightweight terrain surface prepass (`terrain/terrain-material.wgsl`, `terrain/pass.ts`):**
   - Added `evaluateTerrainSurfacePrepassGrad` in `terrain-material.wgsl` dedicated to `fsPrepass` (`normalRoughness` only): eliminates all discarded albedo, cavity shading, `surfaceStrataTint`, and snow albedo work.
   - Beyond `surfaceMat.distances.y` (`240 m`, past GTAO `220 m` and contact-shadow `40 m` fades), returns analytical province slot roughness + macro normal with **zero** surface texture-array fetches.
   - Inside `< 240 m`, caps active prepass layers to `min(maxLayers, 2.0)` with single-scale fine planar taps (`2–4` fetches max vs. up to `48–60` fetches with 4-layer triplanar + macro in `evaluateTerrainSurfaceGrad`). Lit `TerrainPass.fs` continues using full `evaluateTerrainSurfaceGrad`.
   - In `TERRAIN_PREPASS_WGSL`: moved `surfDetailPos` / `dpdx` / `dpdy` inside uniform `if (surfacesOn)`, deferred `pMatUv` inside the morph branch, skipped dead albedo blends when `!surfacesOn`, and removed the redundant second `normalize(N)` after orthogonal `(cosTheta, sinTheta)` cylinder rotation.
3. **Groundcover altitude culling & prepass normal cleanup (`groundcover/pass.ts`, `groundcover/terrain-source.ts`):**
   - Extended `fillTileWindowUniforms` with an optional zero-allocation `outHeightBounds` scratch (`Float32Array`) tracking `[minH, maxH]` across the resident 3×3 tile window.
   - Early-exits `GroundCoverPass.#dispatchScatter` when `cam.h` is vertically farther than `grid.maxRangeM + 1 m` from all resident tiles, eliminating the scatter compute dispatch, prepass draw, and empty full-screen `gpu.groundcover` TBDR render pass at high altitudes (`ref-from-the-ridge`, `great-dusk-climb`).
   - Exposed `hasPrepassWork` and simplified `GC_PREPASS_WGSL` normal folding to avoid redundant `normalize()` calls on front-facing blades with `N.z >= 0.28`.
4. **Trees prepass hints & distant impostor normal skip (`trees/pass.ts`):**
   - Marked `TreesPass` with `readonly prepassHasDiscard = true` and `get hasPrepassWork(): boolean`.
   - In `TREE_IMP_PREPASS_WGSL`, skipped the `normalDepthAtlas` texture fetch for impostors beyond `240 m` (past GTAO `220 m` / contact-shadow `40 m` ranges; foliage roughness `0.76` never triggers wet SSR), writing the cylinder-aligned canopy up normal `vec3(-sinTheta, 0.0, cosTheta)`.

### 2. Reference Views 6 & 7 (`docs/design/33-visual-target.md`, `tools/bench/scenes/`)
- Added `tools/bench/scenes/ref-under-the-plate.ts` (View 6: great ring `/r/amber-hollow/dos-ne?class=great&t=0.752&look=0,6`, `sunVisible ≈ 0.506` right on the moving shadow-plate dusk terminator, continental mountain ridge `groundH ≈ 154.21 m`, segmented shadow-plate arch rising overhead).
- Added `tools/bench/scenes/ref-into-the-ground.ts` (View 7: tuned ring `/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=135&look=0,6`, valley approach ~29 m above the `106.21 m` floor facing a `+315 m` rising rocky mountain wall, `flags: ['digging']`).
- Updated `tools/bench/src/discover.test.ts` to assert all 7 reference views are auto-discovered by `bench-reference-views`.

## Real Apple Metal 3 measurements (`1920x1080`, `high`, full 12-flag M1.5 stack, Chrome `159.0.8154.6`, `0` errors)

| Scene | Metric | Before (p50 / p95 ms) | After (p50 / p95 ms) | Delta (p50) |
| --- | --- | ---: | ---: | ---: |
| `ref-first-light` | `gpu.prepass` | `3.002 / 3.708` | `1.456 / 2.165` (`1.954 / 3.096` w/ contention) | **`-51.5%`** (`-34.9%` w/ contention) |
| `ref-first-light` | `gpu.terrain` | `1.980 / 2.336` | `0.834 / 1.412` | **`-57.9%`** |
| `ref-first-light` | `TOTAL gpu.*` | `16.687` | `9.705` (`12.859` w/ contention) | **`-41.8%`** (`-6.98 ms`) |
| `ref-from-the-ridge` | `gpu.prepass` | `1.856 / 3.996` | `1.188 / 1.931` | **`-36.0%`** (p95 **`-51.7%`**) |
| `ref-from-the-ridge` | `gpu.groundcover` | `1.129 / 2.537` | `0.000 / 0.000` (skipped) | **`-100%`** |
| `ref-from-the-ridge` | `TOTAL gpu.*` | `21.346` | `16.796` | **`-21.3%`** (`-4.55 ms`) |
| `ref-long-dusk` | `gpu.prepass` | `2.402 / 2.741` | `2.203 / 3.463` (w/ contention) | **`-8.3%`** |
| `ref-under-the-plate` (View 6) | `gpu.prepass` | — (new) | `1.331 / 1.960` | `0` errors |

- Note: `water/pass.ts`, `water/water.wgsl`, and `terrain/terrain.wgsl` were intentionally left untouched in this PR to remain 100% disjoint from open PR `#810` (`#792`). Wiring `WaterPass.preparePrepass` + `hasPrepassWork` and a lightweight `water.wgsl` `fsPrepass` can land cleanly after `#810` merges.

## Verification

- Visual inspection on Apple Metal 3 (`1920x1080`, `high`, `0` errors):
  - `ref-under-the-plate` (`3,533 ms`): rolling continental mountains + flanking coves bathed in shadow-plate terminator dusk with segmented shadow-plate arch climbing into the rose-violet sky.
  - `ref-into-the-ground` (`4,241 ms`): green valley floor approaching a towering sunlit craggy grey mountain face with alpine peaks and arch crest behind.
- `tools/bench/visual/visual.test.ts` (**11/11 PASS**): `ref-first-light` `0.05%`, `ref-from-the-ridge` `0.00%`, `ref-into-the-star` `0.04%`, `ref-long-dusk` `0.00%` (all well under `2.5%` tolerance).
- `node tools/check/src/cli.ts`: PASS.
- `@arcward/render` `typecheck` & `lint` (`321` files, `0` issues): PASS.
- `@arcward/tool-bench` `typecheck` & `lint` (`67` files, `0` issues): PASS.
- Node unit tests (`src/prepass/pass.test.ts`, `src/groundcover/cell.test.ts`, `src/terrain/materials/materials.test.ts`, `tools/bench/src/discover.test.ts`): PASS.
- Chromium WebGPU browser tests (`src/frame/hifi.browser.test.ts`, `src/terrain/surfaces-wiring.browser.test.ts`, `src/groundcover/pass.browser.test.ts`, `src/trees/pass.browser.test.ts`, `src/terrain/pass.browser.test.ts`, `src/terrain/materials/materials.browser.test.ts`): PASS (`0` validation errors).
