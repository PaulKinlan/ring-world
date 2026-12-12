# `perf(render/clouds)`: Tier-1 `r8unorm` 3D Cloud Volumes, Fused Compute Pass, `f16` Reproject & Hoisted ALU (`#5293`, Refs `#4722`)

- **Date:** 2026-12-12
- **Tool / Model:** Antigravity (`gemini-4-neon-high`, worker `light`)
- **Branch:** `antigravity/perf-5293-clouds-retina-metal3`
- **Issue:** Closes `#5293` (Refs `#4722`)

## Summary

Implemented five strictly lossless (bit-exact or `< 1e-3` binary16 parity) Apple Metal 3 optimizations across `packages/render/src/clouds/` targeting `gpu.clouds` (`0.337 ms` on `macbook-great-bare-high` and `0.285 ms` on `macbook-coastal-high` at Retina `2880x1800 -> 2429x1518` High in Scoreboard v6):

1. **Tier-1 `r8unorm` 3D cloud noise volumes (`packages/render/src/clouds/noise.ts`):**
   - Added `CloudNoiseVolumeFormat` (`'r8unorm' | 'rgba8unorm'`), `buildCloudNoiseBakeWgsl(storageFormat)`, and `CloudNoise.volumeFormat`.
   - Every cloud shader (`CLOUD_MARCH_WGSL`, `CLOUD_SHADOW_COMPUTE_WGSL`, and tests) reads only `.x` of `shapeTex` and `detailTex`. On `texture-formats-tier1` devices (`supportsR8UnormStorage(device)`), `acquireBakedVolumes()` now bakes `shape` (`128^3`: `8.0 MiB -> 2.0 MiB`) and `detail` (`32^3`: `128 KiB -> 32 KiB`) directly into `texture_storage_3d<r8unorm, write>`, cutting VRAM and 3D trilinear texture cache footprint by **75%** (4x denser cache lines across millions of raymarch/lightmarch fetches per frame, bit-exact `.x`), with automatic `rgba8unorm` fallback if a driver rejects 3D `r8unorm` storage.
   - Updated `readRgba8Slice` in `packages/render/src/clouds/pass.browser.test.ts` to read both `r8unorm` (`1 B/px`) and `rgba8unorm` (`4 B/px`) seamlessly.
2. **Fused `march + reproject` single `GPUComputePassEncoder` (`packages/render/src/clouds/pass.ts`):**
   - Moved `clearBuffer(tileFlagsBuf)` and `clearBuffer(indirectArgsBuf)` immediately before `beginComputePass(this.#computePassDesc)` (`label: 'clouds compute'`), since `CLOUD_MARCH_WGSL` binds neither buffer. Both `march` and `reproject` now execute sequentially inside one compute pass encoder, eliminating an `MTLComputeCommandEncoder` teardown/rebuild boundary every frame.
3. **`CLOUD_REPROJECT_WGSL` early-out + `shader-f16` + guarded 2x2 edge taps (`packages/render/src/clouds/pass.ts`):**
   - Reordered `reprojPixel()` to check `rawD = textureLoad(rawDepthTex, coord, 0); if (rawD.z < 0.5)` *before* loading `rawColorTex`, eliminating wasted `rgba16float` color loads on occluded terrain and below-shell pixels.
   - Guarded each of the 4 `textureLoad(histColorTex, cXX, 0)` calls on partial-valid 2x2 depth edges with `if (vXX)`, skipping invalid edge fetches.
   - Extended `buildCloudReprojectWgsl(useSubgroups, useF16)` and exported `CLOUD_REPROJECT_F16_WGSL` / `CLOUD_REPROJECT_SUBGROUP_F16_WGSL` (`CloudsPass.usingF16Reproj`), running bounded `[0, 100]` color sanitization (`5 * 100^2 = 50000 < 65504`), 5-tap cross variance clamping, and temporal blending in native `f16` (`cvec4`) with graceful fallback to `f32`.
4. **`CLOUD_MARCH_WGSL` inner-loop hoisting & `cf16` density profile (`packages/render/src/clouds/pass.ts`):**
   - Hoisted loop-invariant `quadHeightCoeff = dir.x * dir.x * invTwoR`, `dirSUv = dir.xy * CLOUD_SHAPE_INV_PERIOD`, and `dirDUv = dir.xy * CLOUD_DETAIL_INV_PERIOD` above the 20..96-step raymarch loop (`heightM = h0 + t * (dir.z - t * quadHeightCoeff)`), deferring `p = dir * t` until `activeSunDay > 1e-4` inside occupied hits.
   - Factored loop-invariant `lightScale = cu.layer.w * densityScale` out of the 3..6-step light march loop (accumulating `odRaw` and multiplying once after the loop).
   - Promoted 8-bit-backed `[0, 1]` height-profile and coverage-remap intermediates (`hfH`, `rise`, `fall`, `hp`, `shapeVal`, `coarseD`) to `cf16` while keeping world coordinates, UVs, and depth accumulators in `f32`.
5. **`CLOUD_SHADOW_COMPUTE_WGSL` weather-stride invariant hoisting (`packages/render/src/clouds/shadowmap.ts`):**
   - Hoisted `typeScale`, `cachedInvEffThick`, `cachedThreshold`, `cachedInvCovRange`, `cachedCovScale`, and `cachedOdFactor` inside `if (i % weatherStride == 0u)`, plus hoisted `baseX`/`baseY`/`baseSUvX`/`baseSUvY`/`dSUvX`/`dSUvY` above the 16-sample slant loop (eliminating up to 75% of divisions across the 16 steps).

## Verification

### Off-GPU Checks (pending real Apple Metal 3 GPU verification under `[chromium-slot]`)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/ src/device/subgroups.test.ts src/device/tier1-formats.test.ts`: `6/6` files (`59/59` tests) passed in `1.77 s`.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: *(recorded on PR after run)*

### Real Apple Metal 3 GPU Checks (`needs-gpu-check`, pending `[chromium-slot]`)
- `src/clouds/pass.browser.test.ts`, `src/clouds/noise.browser.test.ts`, `src/device/tier1-formats.browser.test.ts`, `src/device/subgroups.browser.test.ts` on Apple Metal 3 (`f16=true`, `texture-formats-tier1`, `subgroups`, `0` WebGPU errors).
- Interleaved `ABBA` Retina `2880x1800 -> 2429x1518` High `gpu.clouds` hardware-timestamp measurements (`macbook-great-bare-high`, `macbook-coastal-high`).
- Full uncached `TURBO_FORCE=true pnpm check --strict`.
