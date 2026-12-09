# 2026-12-09 — Phase 3 Metal 3 Optimization: `WaterPass` & `prepass.waterSurface` (`Refs #736, #2280`)

**Agent / Model:** `antigravity hydrogen-l-tf-high` (`render-taa`)  
**Branch:** `antigravity/perf-2280-water-phase3-metal3`

## Summary of Changes

1. **3D `prepass.waterSurface` Range Culling (`packages/render/src/water/pass.ts`):**
   - Fixed `inPrepassRange` in `#prepareFrame` to measure 3D distance squared (`nearDist3DSq = nearDistSq + minDh * minDh` against each resident wet tile's `[minSurfaceM, maxSurfaceM]`) instead of horizontal 2D `nearDistSq` alone.
   - Updated batch routing so when `inPrepassRange === false`, even near/mid fine tiles (`!useCoarse`) route to `#midLitOnlyData` rather than `nearFine`/`midFine`. Views higher than `PREPASS_WATER_MAX_DIST_M` (`1,800 m`) above water now report `hasPrepassWork === false` and skip opening `prepass.waterSurface` completely while `water.lit` continues drawing normally.
   - Added high-altitude (`h = 1950 m`) regression coverage in `packages/render/src/water/prepass.test.ts`.

2. **Non-Blocking Async Pipeline Specialization (`W_CAN_FLY`, `W_HAS_MICRO`) (`packages/render/src/water/pass.ts`, `packages/render/src/water/water.wgsl`):**
   - Added `override W_CAN_FLY: bool = true;` and `override W_HAS_MICRO: bool = true;` in `water.wgsl`:
     - When `hasView && hasCamH && camH - minDrawnSurfaceM <= 38 m`, `W_CAN_FLY = false` (`flyFactor = 0.0` bit-exact across ring curvature).
     - When `hasView && hasCamH && minDrawnDist3DSq >= 120^2 m^2`, `W_HAS_MICRO = false` (dead-code-eliminates `< 110 m` capillary ripples + flow crossfades in `fs` and `fsPrepass`, while preserving all `#2496` `> 55 m` multi-scale ocean swells, bathymetry, whitecaps, and sparkle).
   - Replaced synchronous `#resolveLitPipeline` compilation with shared `#resolvePipelineVariant` covering `64` lit variants (`WATER_LIT_VARIANTS`) and `4` prepass variants (`WATER_PREPASS_VARIANTS`). When `device.createRenderPipelineAsync` is present, miss variants compile asynchronously in the background (`#initGen` and `#device` guarded against `destroy()` / re-init races) while frame 1 immediately draws with the matching `(W_CAN_FLY: 1, W_HAS_MICRO: 1)` fallback (`0` stalls, `0` dropped frames); `createRenderPipeline` sync fallback remains for sync-only mock devices.

3. **Targeted Apple Metal 3 `shader-f16` (`wf16`/`wvec*`) & Prepass Precision Polish (`packages/render/src/water/water.wgsl`):**
   - Preserved pure `f32` `WATER_SHADER_WGSL` fallback (`shader-f16` conditional in `pass.ts:init`).
   - Moved `sampleSmoothWaterReflection` into `wvec4`/`wf16` using `dot(s, ones) > wf16(1e-4)`, omitted redundant `clamp` on `clamp-to-edge` sampler UVs, and called `sampleReflectionProbe(reflectDir, roughness)` directly when all 4 SSR neighborhood taps return empty (`wSum <= wf16(0.5)`).
   - Moved high-altitude bathymetry blends (`shallowShelf`, `deepBasin`), `shorePatch`/`shoreLace` shore foam breakup, `shoreHorizonOcc`/`fresnelAlt`, and sparkle `grazing`/`facetGate` into `wf16` while keeping GGX microfacet denominators (`a2`, `spA2`, `denom`, `spDenom`) in `f32`.
   - Replaced `sqrt(distSq)` in `evaluatePrepassWaterNormal` with `invDist = inverseSqrt(max(distSq, 1e-8)); let distM = distSq * invDist;`.

## Empirically Rejected Candidates (Apple Metal 3 ABBA)

- **Hardware Early-Z (`depthReadOnly: true`, `depthCompare: 'greater'`) on `water.lit` (`ablate-water-r3`):** Regressed `1440_river_hero` by `+5.27%` (`0.3963 -> 0.4174 ms`) and caused `1,551 gt1e3` depth diffs (`maxAbs = 0.456299`) on `1440_ocean_flying_600m`.
- **`macroAmp` in `wf16` inside `evaluateSurfaceDetail` (`ablate-water-r2`):** Caused `3,118 gt1e3` (`maxAbs = 0.003418`) on `1440_flying` due to GGX normal sensitivity.
- **`1e-3` SSR sample alpha threshold (`ablate-water-r2`):** Caused `3 gt1e3` on `1440_river_hero`; kept `wf16(1e-4)`.
- **`W_HAS_WAVES` / `W_HAS_FLOW` overrides (`ablate-water-r3`):** Shifted Metal FMA contraction by 1 ULP on `1440_flying` (`124 gt1e3` glint pixels) for `< 1%` delta; omitted.

## Apple Metal 3 Benchmark & Parity (`ablate-water-final.mjs`)

1-pass-per-submit interleaved ABBA (`N = 16`, `selfCheck N = 12`) with `--enable-dawn-features=disable_timestamp_query_quantization`, comparing `origin/main` vs `antigravity/perf-2280-water-phase3-metal3`:

| Scene | Resolution | `selfCheck` | `water.lit` (`main -> curr`) | `water.prepass` | `rgba16float` Parity (`f16` / pure-`f32`) |
| --- | --- | --- | --- | --- | --- |
| `1440_river_hero` (`high`) | `2560x1440` | `-0.06%` | `0.4099 -> 0.3948 ms` (**`-3.22%`**) | `0.1190 -> 0.1180 ms` (`-0.67%`) | `gt1e3=0, maxAbs=0.000977` / `bitDiffs=0` |
| `1440_ocean_flying_600m` (`high`) | `2560x1440` | `+0.33%` | `0.8342 -> 0.7818 ms` (**`-6.34%`**) | `0.1044 -> 0.1041 ms` (`-0.19%`) | `gt1e3=0, maxAbs=0.000732` / `gt1Lsb=0 (1 bit)` |
| `1080_river_laptop` (`low`) | `1920x1080` | `+0.11%` | `0.2990 -> 0.2830 ms` (**`-1.17%`**) | `N/A (prepass skipped)` | `gt1e3=0, maxAbs=0.000488` / `bitDiffs=0` |
| `1440_ocean_orbit_2000m` (`high`) | `2560x1440` | `+0.04%` | `1.0003 -> 0.8715 ms` (**`-10.53%`**) | `livePrepassDraws=0` (`hasPrepassWork=false`) | `gt1e3=0, maxAbs=0.000244` / `bitDiffs=0` |

`gpuErrors: []`, `nans: 0` across all scenes.

## Verification

- `pnpm exec biome check --write packages/render/src/water docs/log/2026-12-09-perf-2280-water-phase3-metal3.md`
- `pnpm --filter @arcward/render typecheck`
- `pnpm --filter @arcward/render exec vitest run --project node src/water/` (`5/5` files, `36/36` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts src/frame/hifi.browser.test.ts` (`2/2` files, `8/8` tests PASS on Metal 3; `render-water/flying` `warm frame CPU 0.060 ms`, `shallowRGB=144.3/203.0/194.4`, `deepRGB=21.6/64.6/92.7`)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
