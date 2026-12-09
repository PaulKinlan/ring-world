# WorldMarkingsPass Phase 2 Apple Metal 3 & `#5060` TBDR Fix

**Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)  
**Refs:** `#736`, `#2280`, `#5060`  
**Branch:** `antigravity/perf-736-render-world-markings-phase2-metal3`  
**Date:** 2026-12-09  

## What Changed (`packages/render/src/world-markings/{decal.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`)

1. **Fixed `#5060` Apple Metal 3 TBDR Vertex Overlap (`pass.ts`, `decal.wgsl`):**
   - **Root cause:** Bindings `2` (`depthTex`) and `3` (`normalRoughTex`) had `GPUShaderStage.FRAGMENT`-only visibility. When upstream opaque/HiFi prepasses (`~0.86 ms+`) ran before `WorldMarkingsPass`, Metal 3 TBDR launched `WorldMarkingsPass`'s `vs` (and its `beginRenderPass` timestamp) concurrently with upstream fragment work, overcounting `gpu.world-markings` (`1.4265 ms` vs `0.5392 ms` standalone behind a `0.86 ms` wall pass).
   - **Fix:** Granted `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` visibility on bindings `2` and `3`, and added a single-vertex (`iIdx == 0u && vIdx == 0u`) `textureLoad(depthTex, (0, 0), 0)` (+ `normalRoughTex` when `WM_HAS_NR` is enabled) dependency multiplied by `0.0` into `out.clipPos.z += zFence`.

2. **Pipeline Specialization & Non-Blocking Async Cache (`pass.ts`, `decal.wgsl`):**
   - Added 3 WGSL pipeline overrides (`WM_HAS_NR: bool = true`, `WM_HAS_EMISSIVE: bool = true`, `WM_HAS_DIST_FADE: bool = true`) eliminating dead normal-decode / depth-reconstruction, `spore-ink` emissive, and horizon distance-fade code paths at compile time.
   - Pre-allocated an 8-slot cache (`#specPipelines`, `#specPendingMask`, `#specFailedMask`) + module-level `VS_CONSTANTS` / `FS_CONSTANTS` / `COLOR_TARGETS` / `PRIMITIVE_STATE` / `DEPTH_STENCIL_STATE` (`0` steady-state per-frame heap allocations in `encode()`). `init()` compiles default slot `7` synchronously/async; non-default variants warm asynchronously via `createRenderPipelineAsync` (falling back cleanly to slot `7`, with sync fallback when `createRenderPipelineAsync` is absent and `#initToken`/`#destroyed` cancellation in `destroy()`).
   - `shader-f16` was ABBA-tested on Metal 3 and **rejected** after producing `10,190` `gt1e3` pixel diffs (`maxAbs = 0.008148`) on HDR `spore-ink` emissive decals (`1440_hifi_em`); pure `f32` was retained across both Metal 3 and SwiftShader.

3. **WGSL Algebraic Hoisting & Early-Outs (`decal.wgsl`):**
   - Pre-scaled `seedTile.zw` atlas tile offsets by `* 0.25` in `vs` (`fma` in `fs`).
   - Added strict mathematical upper-bound alpha reject (`mask * weatherFade * depthFade * distFade * 1.08 <= 0.01`) before `normalRoughTex` / `reconstructDepthNormal`, plus `ndot <= 0.35` skip before `smoothstep(0.35, 0.62, ndot)`.
   - Consolidated `reconstructDepthNormal` to a single `if (!haveSurfN)` call site, replaced 4x scalar `hash21` calls in `rockNoise2` with 4-wide `vec4<f32>` SIMD, and reused shared `frame.invViewProj` columns in `unprojectClipColBase` inside `reconstructDepthNormal`.
   - Deferred `screenUv` computation to `ambientAt` and skipped `frame.sunColor.rgb` multiply when `ndotl <= 0.0 || sunVis <= 0.001`.

## Measured Apple Metal 3 ABBA & `rgba16float` Parity (`origin/main` vs `HEAD`, `verify-world-markings-final.mts`, `n = 24`)

| Scenario (`2560x1440` / `1920x1080`) | `origin/main` p50 | `HEAD` p50 | Delta | `bitDiffs` | `gt1e3` | `maxAbs` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `self_check_1440_hifi` | `0.5897 ms` | `0.5830 ms` | `-1.14%` | `0` | `0` | `0` |
| `1440_hifi_noEm` (`specKey=1`) | `0.6109 ms` | `0.5979 ms` | **`-2.12%`** | `74` | `0` | `0.000061` |
| `1440_hifi_em` (`specKey=3`) | `0.5843 ms` | `0.5790 ms` | **`-0.90%`** | `65` | `0` | `0.000488` |
| `1440_m1_depth` (`specKey=0`) | `0.7627 ms` | `0.6332 ms` | **`-16.98%`** | `55` | `0` | `0.000061` |
| `1440_horizon_fade` (`specKey=5`) | `0.0731 ms` | `0.0707 ms` | **`-3.25%`** | `5` | `0` | `0.000061` |
| `1080_hifi_noEm` (`specKey=1`) | `0.4190 ms` | `0.3769 ms` | **`-10.06%`** | `45` | `0` | `0.000061` |
| `1080_m1_depth` (`specKey=0`) | `0.4272 ms` | `0.3832 ms` | **`-10.30%`** | `42` | `0` | `0.000061` |
| `inframe_0.9ms_wall_1440_hifi` (`#5060`) | `1.4265 ms` | `0.5392 ms` | **`-62.20%`** (`wall=0.862 ms`) | `117` | `0` | `0.000061` |

- **SwiftShader Parity (`verify-world-markings-final.mts --swift`, `1/4` res, `6/6` scenes):** `0` `gt1e3` across all 6 scenarios (`maxAbs <= 0.000061`, `0..5 bitDiffs`; `bitDiffs = 0` on `1440_horizon_fade`).
- **Metal 3 `chromium-isolated` (`src/world-markings/pass.browser.test.ts`):** `1/1` file, `2/2` PASS (`3.72s`): `empty(1920x1080)=0.010ms | 1280x720(hifi,64): p50=0.054ms p95=0.062ms | 1920x1080(hifi,64): p50=0.094ms p95=0.302ms | 1280x720(m1,64): p50=0.059ms p95=0.062ms | 1920x1080(m1,64): p50=0.098ms p95=0.283ms`, `0` validation errors.

## Off-GPU Verification Checks (Post-Final-Edit)
- `pnpm exec biome check packages/render/src/world-markings/`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/world-markings/` (`3/3` files, `16/16` PASS)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
