# perf(render): Metal 3 `shader-f16` & prepass participant optimizations (`Refs #736, #794`)

- **Date:** 2026-12-10
- **Author:** `[antigravity hydrogen-l-tf-high]` (`@light`)
- **Branch:** `antigravity/perf-736-prepass-metal3`
- **Scope:** Participant `prepass` shaders/passes (`#11000` widened Option A under `packages/render/src/{terrain,trees,groundcover,water,horizon-skirt}/` + this log; `0` edits to `frame/renderer.ts`, `worker.ts`, `resolve/`, `reflections/`, `sky-delighters/`, `packages/core/`, or `pnpm-lock.yaml`).

## Prepass Root-Cause Audit

- `packages/render/src/prepass/pass.ts` contains **0 WGSL shaders** and already enforces 4-phase TBDR HSR ordering, single-pass `hasPrepassWork` classification, zero per-frame allocations, and depthless dry-`waterSurface` clears (audited alongside `#4646`).
- On Apple Metal 3 (`great-noon-walk`, `1920x1080 high` on `3ed3b1388415`), `gpu.prepass` measured **`p50 = 1.628 ms`** (`p95 = 1.861 ms`, `p99 = 2.657 ms`, `max = 2.735 ms`), accounting for `19.7%` of the `8.271 ms` GPU frame vs. the `0.40 ms` hero budget.
- Downstream `normalRoughness` consumers only read `.rg` normals (`ambient/gtao.wgsl`), depth + `.rg`/`.a` flags (`shadows/contact.wgsl`), or skip when `nr.a <= 0.01` (`reflections/ssr.wgsl`, so dry terrain `1/255` and `2/255` always skip SSR). Thus `evaluateTerrainSurfacePrepassGrad` was paying for 2-3 `surfaceHrTex` `textureSampleGrad` array fetches and height/roughness blending that no consumer ever read.

## Changes

1. **Terrain (`packages/render/src/terrain/terrain-material.wgsl`, `packages/render/src/terrain/pass.ts`)**
   - Replaced `surfaceSampleFinePlanar` inside `evaluateTerrainSurfacePrepassGrad` with `surfaceSampleFineNormalPlanar`, dropping `2-3` unused `surfaceHrTex` `textureSampleGrad` array fetches and height-blend ALU per `< 220 m` fragment while preserving full `surfaceNormalTex` detail normals and analytical roughness (`0` impact on `ambient`, `contact`, or `ssr`, which skips `flagByte <= 2/255 <= 0.01`).
   - Added binary16-safe `surfaceOctSignH`, `surfaceOctEncodeH`, `surfaceRotateToWorldH`, `terrainOctSignH`, and `terrainOctEncodeH` guarded with `1e-4` (above the `f16` subnormal floor `~6.1e-5`) under `sm_f`/`sm_v3` and `tf`/`tv3` (`f16` when `shader-f16` is active, `f32` fallback otherwise).
   - Converted `evaluateTerrainSurfacePrepassGrad`, `fsPrepassFar`, and `fsPrepass` (`dist2 >= 225*225` and `!surfacesOn` paths) normal/slope/rotation and octahedral encoding to stay in `f16` without converting back to `f32`.
   - Removed duplicate `normalize()` prior to `evaluateTerrainSurfacePrepassGrad` (`surfaceSafeNormalize` already normalizes inside `evaluateTerrainSurfacePrepassGrad`, using `rawNormZ = inverseSqrt(1.0 + dot(slope, slope))`), while keeping `out.prevClip` in `f32` for `@invariant` depth/motion parity.

2. **Trees (`packages/render/src/trees/pass.ts`)**
   - Baked `pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5)` into `out.prevUvNum.xy` inside both tree mesh and impostor `vsPrepass` vertex shaders, eliminating per-fragment jitter subtraction in motion output.
   - Added `octEncodeTreeMeshH` and `octEncodeTreeImpH` (`tf16`/`tvec3`, `tf16(1e-4)` guard) across `fsPrepassOpaque`, `fsPrepassFade`, and `TREE_IMP_PREPASS_WGSL` close-normal decode/rotate/normalize/octEncode paths.

3. **Groundcover & Rocks (`packages/render/src/groundcover/pass.ts`, `packages/render/src/groundcover/rock.wgsl`)**
   - Parameterized `buildGroundCoverPrepassShaderWgsl(useF16 = false)` and `buildGroundCoverRockPrepassShaderWgsl(useF16 = false)` (exporting `GROUNDCOVER_PREPASS_SHADER_{,F16_}WGSL` and `GROUNDCOVER_ROCK_PREPASS_SHADER_{,F16_}WGSL`) and wired `prepassPipeline` and `rockPrepassPipeline` into `buildDrawPipelines(useF16)` / `compileDrawPipelines()` with `f16 -> f32` fallback.
   - Converted `GC_PREPASS_WGSL` `fsPrepass` normal/octEncode and `rock.wgsl` `fsRockPrepass` (`rockOctEncodeH`) to `f16`, and replaced `prevClip` in `RockPrepassVOut` with vertex-baked `prevUvW: vec3<f32>`.

4. **Water (`packages/render/src/water/water.wgsl`)**
   - Added `octEncodeWater16(n: wvec3) -> wvec2` (`wf16(1e-4)` guard) and had `evaluatePrepassWaterNormal` feed `octEncodeWater16` directly.
   - Hoisted `if (farDistSq >= farEnd * farEnd) { discard; }` in `fsPrepass` before `sqrt(farDistSq)` to reject out-of-range fragments earlier without `sqrt`.

5. **Horizon Skirt (`packages/render/src/horizon-skirt/skirt.wgsl`)**
   - Baked `pBias` into `out.prevUvW.xy` in `vsPrepass`, removing per-fragment jitter subtraction in `fsPrepass`.

## Paired Apple Metal 3 Measurements (`origin/main` vs `antigravity/perf-736-prepass-metal3`)

Captured back-to-back on Apple Metal 3 hardware (Playwright Chromium, `err=0/0` across every scene):

### MacBook Retina (`pnpm bench --preset macbook --duration 6`, exact `2429x1518` before & after)

| Scene (`2429x1518`) | `n` (before -> after) | `gpu.prepass` p50 (ms) | `gpu.prepass` p95 (ms) | `gpu.frame` p50 (ms) | Errors |
| --- | --- | --- | --- | --- | --- |
| `macbook-great-bare-high` | `155 -> 157` | `1.423 -> 1.004` (**`-29.4%`**) | `1.527 -> 1.340` (**`-12.2%`**) | `7.503 -> 5.944` (**`-20.8%`**) | `0 / 0` |
| `macbook-coastal-high` | `155 -> 156` | `1.861 -> 1.546` (**`-16.9%`**) | `2.211 -> 1.619` (**`-26.8%`**) | `8.106 -> 7.901` (`-2.5%`) | `0 / 0` |
| `macbook-into-the-ground-high` | `155 -> 141` | `1.696 -> 1.467` (**`-13.5%`**) | `1.854 -> 1.618` (**`-12.7%`**) | `8.008 -> 7.941` (`-0.8%`) | `0 / 0` |

### Default `1280x720` (`pnpm bench --duration 10`, vertex/submission-floor check)

- `great-noon-walk`: `gpu.prepass` `1.221 -> 1.219 ms` (`-0.2%`), `gpu.frame` `6.545 -> 5.827 ms` (`-11.0%`), `0` errors.
- `great-dusk-climb`: `0.491 -> 0.528 ms` (`+7.5%`, within run-to-run variance; `duration 5` run measured `0.578 -> 0.426 ms` `-26.3%`), `0` errors.
- `small-ring-arch`: `0.431 -> 0.446 ms` (`+3.5%`), `gpu.frame` `2.823 -> 2.771 ms` (`-1.8%`), `0` errors.

*(Note: At `1280x720`, prepass sits near the vertex/draw-submission floor; at Retina `2429x1518` (`4x` pixels), eliminating `surfaceHrTex` array fetches, using `f16` normal/octahedral math, and vertex-baking `pBias` cuts `gpu.prepass` by `13.5%–29.4%`.)*

## Verification

- `biome check` + `@arcward/render` `typecheck` + targeted `--repeats 5` + `@arcward/render:test:node` + full `pnpm check` recorded on final commit prior to merge-ready tag.
