# Performance Log — `GalacticBandPass` (`#736`, `#2280`) Phase 3 Metal 3

- **Date:** 2026-12-09
- **Agent / Tool:** `[antigravity render-sky]` (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-galactic-band-f16-phase3-metal3`
- **Issue / Refs:** `Refs #736, #2280`
- **Owned files:**
  - `packages/render/src/galactic-band/galactic-band.wgsl`
  - `packages/render/src/galactic-band/pass.ts`
  - `packages/render/src/galactic-band/pass.test.ts`
  - `packages/render/src/galactic-band/pass.browser.test.ts`
  - `docs/log/2026-12-09-perf-736-render-galactic-band-f16-phase3-metal3.md`

## What Changed

1. **Horizon-First Ordering + Analytical `gn2` Bounds + `exp2()` Dispersion (`galactic-band.wgsl`):**
   - Evaluates atmospheric `horizonVis` (`dir.z`) before `gbOpenSpaceMask(dir)` so below-horizon pixels skip cylinder quadratic intersection, `sqrt`, and Option B `atan2`.
   - Replaced all 3 `exp(-gn2 * k)` evaluations with native `exp2(-gn2 * (k * log2(e)))`, moved `bandCore` and `denseThresh` calculation inside `gn2 < 1.34120` (`bandHalo <= 0.008` skip), gated absorbing dust-rift FBM (`gbFbm2(..., 107u)`) to `gn2 < 0.075` (`exp(-0.075 * 145) = 1.88e-5`), and gated nebula FBM (`gbFbm2(..., 211u)`) to `gn2 < 0.42`.

2. **4-Corner `vec4<u32>` SIMD Noise + Shared Cube-Face UV + `vec2<u32>` SIMD Star Hashes (`galactic-band.wgsl`):**
   - Replaced 4 sequential scalar `gbHash21` calls in `gbVnoise2` with one 4-wide `vec4<u32>` SIMD integer hash pass (`(ix, ix+1, ix, ix+1)`, `(iy, iy, iy+1, iy+1)`).
   - Shared `gbCubeFaceUv(dIn, &faceId)` projection once across both star layers (`gridScale = 84.0` and `168.0`), moved threshold check to pure integer `u24` (`hh < u32(threshold * 16777216.0)`) before `f32` conversion, and evaluated star center hashes `(h1, h2)` in one `vec2<u32>` SIMD pass.
   - Preserved `f32` precision for `dir`, `gbOpenSpaceMask` (exact `#2681` Option B end-cap occlusion), cube-face cell offsets, and star `core` / `lum` radius attenuation, while running value-noise interpolation, band/nebula shading, twinkle modulation, and HDR accumulation in `gbh`/`gbh2`/`gbh3` (`f16` when supported, `f32` fallback).

3. **Pipeline Specialization Overrides + Conditional `shader-f16` (`pass.ts`, `galactic-band.wgsl`):**
   - Added `override GB_IS_CAPPED: bool = false;` and `override GB_HAS_AIR: bool = true;` cached across 4 `(isCapped, hasAir)` slots in `GalacticBandPass` (dead-code-eliminating capped cylinder end-cap / Option B `atan2` on Open Ringworld, and horizon extinction + twinkle `sin()` on airless worlds).
   - Added `buildGalacticBandShaderWgsl(useF16)` + `usedF16` getter with automatic pure-`f32` fallback, `#initToken` preemption cleanup if `destroy()` runs after `paramsBuffer` allocation, `applySharedColorViewport` on standalone fallback, and removed per-frame `performance.now()` syscalls from `encode()`.

4. **Test Coverage Updates (`pass.test.ts`, `pass.browser.test.ts`):**
   - Verified `buildGalacticBandShaderWgsl(false)` vs `(true)` WGSL invariants, standalone fallback `setViewport` spy, and zero per-frame `performance.now()`.
   - Added `isSoftwareWebGpuAdapter` non-skipping browser test verifying `f32` + `shader-f16` compilation (`0` errors) and GPU `timestamp-query` budget (`p50 < 3.0 ms` on hardware / `< 25.0 ms` on `320x180` software adapter).

## Metal 3 Clock-Locked ABBA Measurements

Measured via isolated real Apple Metal 3 WebGPU (`chromium-isolated` Dawn, `QUADS=10, REPS=8`, `gpuErrors = []`, `0` NaNs across all 5 scenes):

### Round 1 — `V3_f16_spec` Discovery & Rejected Vertex Hoist (`R2`)
- **R1:** Ordering `horizonVis` first + `exp2()` + `gn2` dust/nebula bounds + shared cube UV + `GB_IS_CAPPED`/`GB_HAS_AIR` specialization + `f16` (`V3_f16_spec`) achieved `-8.94%` to `-24.7%` paired vs baseline (`gt1e3 = 0..2`).
- **R2 (`V5_vs_hoist` rejected):** Hoisting inertial `dIn` and `(gx, gy, gn)` across extra vertex varyings regressed 4/5 scenes (`S1` `0.2105 -> 0.2381 ms`, `S4` `0.2638 -> 0.2671 ms`, `S5` `0.2414 -> 0.2524 ms`) due to interpolator/register pressure -> **rejected**.
- **R2 (`V4_simd_u32`):** Keeping star `core` / `lum` in `f32` eliminated the 2 channels `> 1e-3`, reaching **`100.00000% <= 1e-3`, `gt1e3 = 0`** across all 5 scenes (`-15.13%` to `-24.06%` paired).

### Round 3 — Shipped Candidate (`V7_rm_star2`) + Pure-`f32` Fallback (`V4_f32`)

- **A/A Null Control (`V0_AA`):** `-0.32%` to `-1.78%` paired (`maxAbs = 0`).
- **Shipped (`f16` path, `100.00000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 0.000488..0.000732`, `0` NaNs):**
  - `S1_open_night_1080p`: `0.27312 -> 0.22355 ms` (`-20.81%` paired)
  - `S2_airless_1440p`: `0.33171 -> 0.24925 ms` (`-30.31%` paired)
  - `S3_horizon_1080p`: `0.16728 -> 0.12982 ms` (`-24.45%` paired)
  - `S4_optB_1440p`: `0.30450 -> 0.25475 ms` (`-16.03%` paired)
  - `S5_offplane_1080p`: `0.29335 -> 0.24185 ms` (`-10.02%` paired)
- **Pure-`f32` Fallback (`100.00000% <= 1e-3`, `gt1e3 = 0`, `maxAbs = 0.000122..0.000244`, `0` NaNs):**
  - `-5.54%` to `-18.67%` paired across sky/horizon/Option B scenes.

## Post-Edit Verification Runs

- `pnpm exec biome check packages/render/src/galactic-band/` -> `Checked 5 files in 7ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit` -> exit `0`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/galactic-band/` -> `1 passed (1)`, `6 passed (6)` (`packGalacticBandUniforms normalised=305.2 ns/frame`)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/galactic-band/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` -> `2 passed (2)`, `4 passed (4)` in `2.73s` (`1080p high` CPU `0.0270 ms/frame`, GPU `f16=true sw=false p50=0.2290 ms p95=1.8304 ms`)
- `node --experimental-strip-types tools/check/src/cli.ts` -> all `16/16` repo checks passed
- `pnpm --filter @arcward/web run build` -> exit `0` (`1622 modules transformed`, `built in 1.34s`)
