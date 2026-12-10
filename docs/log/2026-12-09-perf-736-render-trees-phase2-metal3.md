# 2026-12-09 — Phase 2 Apple Metal 3 `TreePass` Optimization (`Refs #736, #2280`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`ui-craft` original Phase 2 + `render-sky` post-`#2456` rebase & Metal 3 `shader-f16` / `fly5k` verification)
- **Branch:** `antigravity/perf-736-render-trees-phase2-metal3`
- **Base:** rebased onto `origin/main` (`4cbb33e5`, preserving merged `#2456` `feat-render-trees-flying-draw-distance`; original base `089a0860`)
- **Scope (`8` files in `packages/render/src/trees/` + this log):**
  - `packages/render/src/trees/cull.wgsl`
  - `packages/render/src/trees/lighting.ts`
  - `packages/render/src/trees/trees.wgsl`
  - `packages/render/src/trees/impostor-draw.wgsl`
  - `packages/render/src/trees/pass.ts`
  - `packages/render/src/trees/impostors.test.ts`
  - `packages/render/src/trees/lifecycle.test.ts`
  - `packages/render/src/trees/pass.browser.test.ts`

## What Changed

1. **Compute-stage per-instance precomputation (`cull.wgsl`, `trees.wgsl`, `impostor-draw.wgsl`, `pass.ts`):**
   - Added `@binding(9) treeParams: CullTreeParams` and `@binding(10) visibleAux: array<vec4<f32>>` (`3.00 MiB` total after `#2456` rebase: `32,768 * 2` mesh `vec4`s + `131,072 * 1` impostor `vec4`s) to `csScatter`, wired read-only in `trees.wgsl` (`@binding(5)`) and `impostor-draw.wgsl` (`@binding(7)`).
   - **Band 0/1 meshes (`2 x vec4` in `visibleAux`):** `csScatter` computes `cos(yaw)`, `sin(yaw)`, primary wind sway factor (`cur`/`prev`), and `windOffset` horizontal vectors (`curHoriz`/`prevHoriz`) once per visible tree instead of repeating `300-1,500x` per vertex across `vs` and `vsPrepass`. Skips `windChanged`/`windOffset` work entirely for distant impostor-only instances.
   - **Band 2 impostors (`1 x vec4` in `visibleAux`):** `csScatter` stores `(cy, sy, azIdx / 8.0, elevT)` once per visible impostor, eliminating `cos(yaw)`, `sin(yaw)`, `atan2`, and `asin` from `impostor-draw.wgsl` `vs` and `vsPrepass` while keeping `visibleAux` per-impostor footprint compact (`16 B`; a `5-vec4` `80 B` alternative was ablated and rejected after saturating vertex memory bandwidth at `0.0%` on `overview_1440_high`, and `bitcast<f32>` IEEE-754 finite packing was rejected after `11-bit` `cy/sy` quantization caused `maxAbs = 1.65` silhouette diffs).
   - **Extended-range Taylor `treeSincSafe` (`|x| < 0.08`, error `< 5.2e-11`):** added `treeSincSafe` / `treeCylinderCamRelPos` in `lighting.ts` and `cull.wgsl`, skipping hardware `sin(x)/x` calls across orbital (`100 km`) and great (`1,000 km`) rings in `cull.wgsl`, `trees.wgsl`, `impostor-draw.wgsl`, and `TREE_MESH_PREPASS_WGSL`.

2. **Vertex, prepass, and fragment trims (`lighting.ts`, `trees.wgsl`, `impostor-draw.wgsl`, `pass.ts`):**
   - `lighting.ts`: branched `shadeTreeVertexAlbedo` (`if (isLeaf >= 1.0)` / `if (isLeaf <= 0.0)`) so ~80% leaf vertices skip `atan2`/`sin(7*angle)`/`cos(13*angle)`/rootCollar/underCanopy and bark vertices skip `lobeWave`/`crownExposure`; factored `shadeTreeLit` default return around `shadedAlbedo * (hemi + ...)`.
   - `pass.ts` (`TREE_LIGHT_RET_HOOKED`): returns `ambLit` immediately when `sunVis <= 1e-5` or `sh <= 0.0` (skipping `direct` and `shadeFoliage`), and returns `baseLit` immediately when `isLeaf <= 0.0` (skipping `shadeFoliage` on bark).
   - `trees.wgsl`: skipped `backScatter` VS math when `isLeaf <= 0.0`; moved `fadeCode` to `@location(4) @interpolate(flat) fadeCode`.
   - `impostor-draw.wgsl` + `TREE_IMP_PREPASS_WGSL`: fast-pathed `elevT` via `lz >= 0.6065` / `lz <= 0.4175` (skipping `asin` outside the blend zone), folded `elevRow` `0.0 / 0.5` `fma` in `computeImpostorAtlasUv`, hoisted `farOct` flat in `TREE_IMP_PREPASS_WGSL` `vsPrepass` so `dist > 240 m` skips `normalDepthAtlas` and `octEncode` per fragment, and packed `prevUvNum: vec3<f32>` in both mesh and impostor `vsPrepass` shaders.

3. **Ablated & Rejected Candidates (Apple Metal 3):**
   - `shader-f16` on `shadeFoliage`/`shadeTreeLit`/`shadeImpostorSample`: regressed `walk_1080_low` (`+3.32%` total) and introduced `227,473` `>1e-3` HDR diffs (`maxAbs = 0.007813`) on `overview_1440_high`; kept pure `f32`.
   - `5-vec4` (`80 B`) impostor precomputation in `visibleAux`: increased bandwidth on `60k`-impostor overviews (`8.91 MB` buffer vs `2.62 MB`).

## Apple Metal 3 Measurements (`origin/main` vs `HEAD`)

Measured with `verify-trees-final.mts` on Apple Metal 3 (`40` interleaved `A B B A` samples/side after `16` warmup CBs; `self_check_walk1440` median delta `+1.42%` total / `-0.09%` `preOp` / `+0.89%` `preImp` / `-0.63%` `colEq`):

| Scene | `tot` (`main` -> `HEAD`) | Delta | `color` Parity (`rgba16float`) | `nr` Parity (`rgba8unorm`) | `mot` Parity (`rg16float`) |
| --- | --- | ---: | --- | --- | --- |
| `walk_1440_high` | `1.1870 -> 1.1762 ms` | `-0.91%` (`preImp -1.41%`) | `gt1e3=0, maxAbs=0.000977` (`115` bitDiffs) | `byteDiffs=24, maxByteDiff=1` | `gt1e3=0, maxAbs=0.000002` |
| `overview_1440_high` | `2.3576 -> 2.3345 ms` | `-0.98%` (`preOp -1.60%, preImp -0.82%`) | `gt1e3=0, maxAbs=0.000977` (`163` bitDiffs) | `byteDiffs=0, maxByteDiff=0` | `gt1e3=0, maxAbs=0.000002` |
| `walk_1080_low` | `0.8416 -> 0.8327 ms` | `-1.06%` (`preOp -3.24%, preImp -0.97%, colEq -0.98%`) | `gt1e3=0, maxAbs=0.000977` (`37` bitDiffs) | `byteDiffs=0, maxByteDiff=0` | `gt1e3=0, maxAbs=0.000002` |
| `night_1440_high` (`sunVis=0`) | `1.1343 -> 1.1143 ms` | `-1.76%` (`preOp -3.45%, preImp -4.55%`) | `gt1e3=0, maxAbs=0.000008` (`42` bitDiffs) | `byteDiffs=24, maxByteDiff=1` | `gt1e3=0, maxAbs=0.000002` |

- `Imp1Vec4` isolated walk check (`ablate-clean-2.mts`, `n=24`): `walk_1440` `preOp -7.40%`, `preImp -5.48%`, `colEq -5.00%`, `tot -4.88%`, `bitDiffs=70, gt1e3=0, maxAbs=0.000244`; `over_1440` `bitDiffs=0, maxAbs=0`; `walk_1080_low` `bitDiffs=0, maxAbs=0`.
- `node tools/bench/gpu-checks/render-trees.ts --headless --seconds=2 --trees-only` (`1920x1080` low, `apple metal-3`): **PASS** (`gpu.trees` `p50 = 0.637 ms`, `p95 = 1.664 ms <= 2.5 ms` budget, `render.encode` `p50 = 0.145 ms`, `errors: none`).

## Verification

- Metal 3 `chromium-isolated`: `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts src/shadows/lit-wiring.browser.test.ts src/ambient/wiring.browser.test.ts src/frame/hifi.browser.test.ts` — **`4/4` files, `21/21` tests PASS** (`4.11s`, warm encode CPU max `0.105 ms` vs `3 ms` budget).
- `pnpm exec biome check packages/render/src/trees/` — PASS (`0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS.
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/` — **`7/7` files, `47/47` tests PASS**.
- `node tools/check/src/cli.ts` — PASS.
- `pnpm --filter @arcward/web run build` — PASS.

## Post-`#2456` Rebase & Metal 3 `shader-f16` / `fly5k` Verification (`render-sky`)

1. **Rebase onto `origin/main` (`4cbb33e5`, incl. merged `#2456` `a0a6cabb`):**
   - Preserved all of `#2456` `feat-render-trees-flying-draw-distance`: 5.2 km flying draw distance, `MAX_VISIBLE_IMPOSTOR = 131_072`, `1.0x` uninflated impostor scale, AGL height estimator, `visibleAux` stride/capacity (`(MAX_VISIBLE_MESH * 2 + MAX_VISIBLE_IMPOSTOR * 1) * 16 = 3,145,728 B`), and `pass.browser.test.ts`'s `scale = 2.5` software-WebGPU test coverage.

2. **Post-rebase Apple Metal 3 `ABBA` Ablation (`ablate-trees-r4.mjs`, 12 alternating `ABBA`/`BAAB` quads/scene, `self_check_walk_1440` median `-0.29%`):**
   - **`origin/main` (`4cbb33e5`) vs `HEAD` (pure `f32` Phase 2):**
     - `walk_1440_high`: `0.724 -> 0.704 ms` (`-2.85%` med / `-2.77%` paired / `-4.57%` `colEq`), `0` `col` `bitDiffs`, `0` `nr` `byteDiffs`.
     - `overview_1440_high`: `1.295 -> 1.258 ms` (`-2.82%` med / `-2.74%` paired / `-2.71%` `p10`).
     - `fly5k_1440_high` (`#2456` 5.2 km skirt, `camH = 1200 m`): `1.105 -> 1.103 ms` (`-0.21%` med, `-1.28%` `colEq`).
     - `night_1440_high` (`sunVis = 0`): `-1.56%` paired / `-3.49%` `p10`, `0` `gt1e3`, `0` `nr` `byteDiffs`.
   - **Conditionally targeted `shader-f16` & `DrawBucket` candidates evaluated & empirically rejected (`HEAD` stays pure `f32`):**
     - `F1_imp_local_f16`: `287,515` `gt1e3` (`maxAbs = 0.0586`) on `fly5k_1440_high` and `60,059` `gt1e3` (`maxAbs = 0.0234`) on `overview_1440_high` -> rejected.
     - `F5_hemiF16` (`skyOcc`/`skyFill`/`groundFill`/`hemi` in `f16`): `20,009` `gt1e3` (`maxAbs = 0.001953`) on `fly5k_1440_high` and `4.10M` `gt1Lsb` on `walk_1440_high` -> rejected.
     - `F3_preF16` (`TREE_IMP_PREPASS_WGSL` `nLocal -> worldN` in `f16`): within timing noise (`+0.20%` `walk_1440_high`, `-0.19%` `fly5k_1440_high`, `-0.01%` `night_1440_high`) with `6` `gt1e3` (`maxAbs = 0.5313`) on `fly5k_1440_high` -> rejected.
     - `N1a_fitOnly` & `N1_bucketTrim` (`DrawBucket` precomputed `fit` / unnormalized `rawTanView`): within timing noise (`+0.37%` / `-0.05%` `fly5k_1440_high`, `-0.61%` `walk_1440_high`) with `247..283` `gt1e3` (`maxAbs = 1.8214`) rasterizer edge shifts on `fly5k_1440_high` -> rejected.

3. **Post-rebase Metal 3 GPU Verification (`HEAD`):**
   - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts src/shadows/lit-wiring.browser.test.ts src/ambient/wiring.browser.test.ts src/frame/hifi.browser.test.ts` — **`4/4` files, `22/22` tests PASS** (incl. `pass.browser.test.ts` `11/11`, warm encode CPU `max = 0.120 ms` vs `3 ms` budget).
   - `node tools/bench/gpu-checks/render-trees.ts --headless --seconds=2 --trees-only` (`1920x1080` low, `apple metal-3`): **PASS** (`gpu.trees` `p50 = 0.409 ms`, `p95 = 0.584 ms <= 2.5 ms` budget; `render.encode` `p50 = 0.156 ms`, `p95 = 0.310 ms`; `Errors reported: none`).
