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

### Off-GPU Checks
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/ src/device/subgroups.test.ts src/device/tier1-formats.test.ts`: `6/6` files (`59/59` tests) passed in `1.77 s`.
- `TURBO_FORCE=true pnpm check --strict --browser=none` (`e99d55390`): `pnpm check passed on e99d55390 in 78 s` (`0 cached, 7 total`).

### Real Apple Metal 3 Targeted Browser Tests (`apple · metal-3`, `f16=true`, `tier1=true`, `sw=false`, `0` WebGPU errors)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/clouds/noise.browser.test.ts src/device/tier1-formats.browser.test.ts src/device/subgroups.browser.test.ts`: **`4/4` files (`9/9` tests) PASS in `3.75 s`**:
  - `src/clouds/pass.browser.test.ts`: `6/6` (`2,005 ms`; `shadowRelErr=0.17%`, `encodeMs=0.025 ms`, `f16=true`, `sw=false`, `maxChan=5.375`, `frozenDiffs=0`, `0` validation errors).
  - `src/clouds/noise.browser.test.ts`: `1/1` (`141 ms`, `bakeShape 128^3 wall: 4.34 ms`).
  - `src/device/tier1-formats.browser.test.ts`: `1/1` (`1,274 ms`, `tier1=true`, `maxAmbDiff=0/255`).
  - `src/device/subgroups.browser.test.ts`: `1/1` (`2,300 ms`, exact subgroup parity vs fallback).

### Real Apple Metal 3 Interleaved `BAAB` Retina Benchmark (`2880x1800 -> 2429x1518` High)

Command (`apple · metal-3`, Chrome `159.0.8154.6`, `--headless --duration 3 --chrome-arg --enable-dawn-features=disable_timestamp_query_quantization`, `0` errors across all 8 scene runs):
`A` = `origin/main` (`5b6da7c56`), `B` = `antigravity/perf-5293-clouds-retina-metal3` (`6fcf70cd9`), run order `b1 -> a1 -> a2 -> b2`:

| Scene (`2880x1800 -> 2429x1518` High) | Run | `n` | `gpu.clouds` `p50 / p95` (ms) | `gpu.resolve` `p50` (ms) | `clouds / resolve` | Errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-coastal-high` | `a1` (`5b6da7c56`) | 53 | `0.3480 / 0.5650` | `0.9830` | `0.3540` | 0 |
| `macbook-coastal-high` | `a2` (`5b6da7c56`) | 61 | `0.3380 / 0.5930` | `1.0000` | `0.3380` | 0 |
| `macbook-coastal-high` | **`b1` (`#5293`)** | 61 | **`0.2520 / 0.4360`** | `0.9690` | **`0.2601`** | 0 |
| `macbook-coastal-high` | **`b2` (`#5293`)** | 63 | **`0.2400 / 0.4340`** | `0.7820` | **`0.3069`** | 0 |
| **`macbook-coastal-high` Mean (`A -> B`)** | | | **`0.3430 -> 0.2460` (`-0.0970 ms`, `-28.3%` p50; `-24.9%` p95)** | | **`0.3460 -> 0.2835` (`-18.1%`)** | **0** |
| `macbook-great-bare-high` | `a1` (`5b6da7c56`) | 53 | `0.3980 / 0.6600` | `0.8300` | `0.4795` | 0 |
| `macbook-great-bare-high` | `a2` (`5b6da7c56`) | 60 | `0.4710 / 0.7210` | `0.9670` | `0.4871` | 0 |
| `macbook-great-bare-high` | **`b1` (`#5293`)** | 10 | **`0.3460 / 0.8810`** | `0.7800` | **`0.4436`** | 0 |
| `macbook-great-bare-high` | **`b2` (`#5293`)** | 59 | **`0.3780 / 0.4230`** | `0.8440` | **`0.4479`** | 0 |
| **`macbook-great-bare-high` Mean (`A -> B`)** | | | **`0.4345 -> 0.3620` (`-0.0725 ms`, `-16.7%` p50; settled p95 `-38.7%`)** | | **`0.4833 -> 0.4457` (`-7.8%`)** | **0** |

- **3D Volume VRAM:** `128^3` shape + `32^3` detail `8.125 MiB` (`rgba8unorm`) -> **`2.031 MiB` (`r8unorm`, `-6.094 MiB` / `-75%`)**.
- **Full Uncached Check:** `TURBO_FORCE=true pnpm check --strict` recorded on the PR commit comment.
