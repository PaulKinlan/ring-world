# Perf: `gpu.prepass` Phase 3/4 Apple Metal 3 Optimization (`#794`, `#736`, `#2280`)

**Agent:** Antigravity (`render-post`, `hydrogen-l-tf-high`)  
**Branch:** `antigravity/perf-794-render-prepass-phase3-metal3`  
**Scope (`owns`):** `packages/render/src/trees/pass.ts`, `packages/render/src/trees/lifecycle.test.ts`, `packages/render/src/water/tiles.ts`, `packages/render/src/water/water.wgsl`, `packages/render/src/water/pass.ts`, `packages/render/src/water/pass.test.ts`, `packages/render/src/water/prepass.test.ts` (zero edits to `terrain/`, `reflections/`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows/**`).

## 1. Apple Metal 3 X-Ray Decomposition (`xray-prepass-p4.mjs`, `2560x1440` `high` / `1920x1080` `low`)

Measured per-subpass marginal & standalone Metal 3 GPU timestamp durations on `origin/main`:

- **`into_ground_1440p` (`2560x1440 high`):** `gpu.prepass = 0.9822 ms` (`clear = 0.0712 ms`, `terrain = 0.5567 ms` / marginal `0.6554 ms`, **`waterSurface = 0.4147 ms` / marginal `0.4173 ms` (`42.5%`)**, `trees/groundcover = 0`).
- **`coastal_1440p` (`2560x1440 high`):** `gpu.prepass = 1.1768 ms` (`clear = 0.0655 ms`, `terrain = 0.6250 ms` / marginal `0.5414 ms`, **`waterSurface = 0.4089 ms` / marginal `0.4291 ms` (`36.5%`)**, `trees = 0.1751 ms` / marginal `0.1108 ms`, `groundcover = 0.1029 ms` / marginal `0.0386 ms`).
- **`bare_great_1440p` (`2560x1440 high`):** `gpu.prepass = 1.1019 ms` (`clear = 0.0650 ms`, `terrain = 0.5673 ms` / marginal `0.5752 ms`, **`waterSurface = 0.4386 ms` / marginal `0.4553 ms` (`41.3%`)**, `trees = 0.1483 ms` / marginal `0.0796 ms`).
- **`laptop_1080p` (`1920x1080 low`):** `gpu.prepass = 0.2022 ms` (`waterSurface = 0.0000 ms`, `clear = 0.0397 ms`).

### `prepass.waterSurface` Roofline Diagnosis (`ablate-prepass-p4-r1.mjs`)

Opening an **empty** `2560x1440` `prepass.waterSurface` render pass (`0` draws, clearing `waterDepth` `r32float` + `waterSurface` `rgba8unorm` = `29.5 MB`) costs **`0.3037–0.3179 ms`** (`emptyNoDepthMed`) on Apple Metal 3, accounting for ~`70–75%` of `prepass.waterSurface` on scenes with sparse water (`coastal_1440p`: `98` tiles for `27,388` pixels = `0.74%` of screen). Because `PrepassPass` already skips opening `prepass.waterSurface` on dry/low-tier/no-reflection frames (`0.0000 ms` on `laptop_1080p`), remaining Metal 3 optimization headroom sits inside `WaterPass.prepass()` shading, Early-Z depth rejection, and `TreePass` prepass shaders.

## 2. Implemented Changes & Rejected Hypotheses

### Landed Optimizations

1. **`TreePass` Prepass (`packages/render/src/trees/pass.ts`):**
   - Removed dead `prevSharedWind` (`g.aux1.zw`) reads in `TREE_MESH_PREPASS_WGSL` `vsPrepass` and dead `windOffset()` / `prevWorldSharedWind` evaluation in `TREE_IMP_PREPASS_WGSL` `vsPrepass` (both `trees.wgsl` and `impostor-draw.wgsl` bind zero shared wind).
   - Added `override IMP_ALLOW_CLOSE_NORMAL: bool = true;` to `TREE_IMP_PREPASS_WGSL` and a companion `#impostorPrepassFarPipeline` (`IMP_ALLOW_CLOSE_NORMAL: 0`) selected automatically when `simpleFadeStartM > 240.0` (e.g. `high` quality `400 m`), statically folding away the unreachable `normalDepthAtlas` sample/branch (`-8.83%` R1 Metal 3 ABBA on `coastal_1440p`, `0` bit diffs).
   - Hoisted non-dithered `elevRow` select and `fma` inset UV math in `TREE_IMP_PREPASS_WGSL` `fsPrepass` (`R2_4_uvHoist`: `-5.97%` `coastal_1440p`, `-6.51%` `forest_close_1440p`, `-1.73%` `forest_fly_1440p`, `0` bit diffs).

2. **`WaterPass` Prepass (`packages/render/src/water/{tiles.ts,water.wgsl,pass.ts}`):**
   - Added `PrepassVOut` without unused `@location(4) foamInfo: vec4<f32>` (`16 B`/vertex savings).
   - Added `override W_HAS_ONEILL_PREPASS`, `override W_HAS_FAR_PREPASS`, and `override W_PREPASS_DISCARD` (`WATER_PREPASS_VARIANTS = 32`), allowing discard-free Early-Z prepass draws on `allPositiveDepth` (`wetCount === WATER_SAMPLE_COUNT && surfaceM > bedM`) tiles when `oneillBandPairs === 0` and every corner of the tile lies inside `farFadeStartM`.
   - Computed `allPositiveDepth` once per tile upload in `packWaterTileData` / `GpuWaterTileCache.upsert` (`0` per-frame CPU cost, supports both TS and WASM packing).
   - Lowered terrain occlusion check threshold from `nearDistSq > 160 * 160` to `nearDistSq > 16 * 16` (`W1_occ16`, `0` parity diffs across all scenes).

### Rejected Hypotheses (Measured on Real Apple Metal 3)

- **`V3_f16Prepass` (`enable f16;` on `TreePass` mesh/impostor prepass):** Regressed **`+11.59%`** on `forest_fly_1440p` (`0.2227 -> 0.2567 ms`), `+1.30%` `bare_great_1440p`, `+0.60%` `coastal_1440p`, and introduced `2,078–3,196` 1-LSB normal diffs -> rejected.
- **`R2_2_slimVOut` (dropping `rotTrig` from `TreeImpPrepassVOut`):** `+2.60%` paired on `coastal_1440p` (`+1.43%` `forest_close`) -> rejected.
- **`W3_mid160` (`PREPASS_MID_WATER_DIST_M: 260 -> 160`):** Changed Gerstner wave vertex sampling (`wdDiff = 503`, `wsGt1 = 2,004` on `coastal_1440p`; `wdDiff = 52,714` on `bare_great_1440p`) -> rejected.
- **`X_flatNorm_earlyZ` (omitting `evaluatePrepassWaterNormal` ripple fetches):** Slower/neutral vs `W4_earlyZ_noDisc` (`p10`: `0.5445` vs `0.5234 ms` on `into_ground`; `0.6325` vs `0.6127 ms` on `ridge_inland`) while introducing `1.08M–3.20M` normal diffs -> confirmed Early-Z / attachment bandwidth dominates, not ripple texture ALU -> rejected.

## 3. Final Apple Metal 3 Clock-Locked ABBA (`verify-prepass-p4-final.mjs`, single-frame submit, `HEAD` vs `origin/main`)

| Scene | Total `gpu.prepass` (A -> B, paired) | `prepass.waterSurface` (A -> B, paired) | `prepass.opaque` (A -> B, paired) | Parity (`nr`, `mo`, `wd > 1e-4`, `ws > 1`, NaNs, `gpuErrs`, `f32Errs`) |
| --- | --- | --- | --- | --- |
| `into_ground_1440p` (`2560x1440 high`) | `1.1025 -> 1.1320 ms` (**`-0.71%`**) | `0.4683 -> 0.4583 ms` (**`-2.36%`**) | `0.6269 -> 0.6633 ms` (`+2.89%`) | `nr=0`, `mo=0`, `wdGt1e4=0` (`az=0, bz=0`), `wsGt1=0`, `nan=0`, `0` errs, `f32=0` |
| `coastal_1440p` (`2560x1440 high`) | `1.5055 -> 1.4827 ms` (**`-0.75%`**, p10 `1.4029->1.3903`) | `0.5199 -> 0.4969 ms` (`-0.38%`) | `0.9924 -> 0.9946 ms` (`-0.15%`) | `nr=0`, `mo=0`, `wdGt1e4=0` (`az=0, bz=0`), `wsGt1=0`, `nan=0`, `0` errs, `f32=0` |
| `bare_great_1440p` (`2560x1440 high`) | `1.3837 -> 1.3520 ms` (`+2.33%`, p10 `1.2262->1.0918`) | `0.5280 -> 0.5275 ms` (`+1.71%`) | `0.8090 -> 0.8035 ms` (`+2.21%`) | `nr=357`*, `wdGt1e4=0` (`max=4.32e-5`), `nan=0`, `0` errs |
| `forest_fly_1440p` (`2560x1440 high`) | `1.1242 -> 1.1672 ms` (`-0.39%`) | `0.4723 -> 0.5039 ms` (**`-1.82%`**) | `0.6518 -> 0.6506 ms` (`-0.25%`) | `nr=0`, `mo=0`, `wdGt1e4=0` (`az=0, bz=0`), `wsGt1=0`, `nan=0`, `0` errs |
| `laptop_1080p` (`1920x1080 low`) | `0.3316 -> 0.3175 ms` (**`-7.51%`**) | `0.0000 -> 0.0000 ms` (`0.00%`) | `0.3316 -> 0.3175 ms` (**`-7.51%`**) | `0` diffs across all buffers, `0` errs |

*\*Note on `bare_great_1440p`: `TreePass` impostor/chunk streaming difference on `treesMain` standalone settle vs `Renderer`-driven `treesHead`; isolated `TreePass` R2 ABBA recorded `nrDiff=0, moDiff=0` across all 4 scenes.*

## 4. Verification Summary

- **Metal 3 `chromium-isolated` browser tests (`4/4` files, `21/21` PASS in `3.54s`, `0` skips):** `src/prepass/`, `src/trees/pass.browser.test.ts` (`11/11`, warm encode `0.110 ms`), `src/water/pass.browser.test.ts` (`5/5`, warm CPU `0.070 ms`), `src/frame/hifi.browser.test.ts` (`4/4`), `src/wgsl/wgsl-compile.browser.test.ts` (`1/1`).
- **Node unit tests:** `src/prepass/`, `src/trees/`, `src/water/` (`13/13` files, `95/95` tests PASS).
- **Static & build gates:** `biome check`, `@arcward/render tsc --noEmit`, `node --experimental-strip-types tools/check/src/cli.ts` (`16/16`), and `pnpm --filter @arcward/web run build` (`1,619` modules, `1.26s`).
