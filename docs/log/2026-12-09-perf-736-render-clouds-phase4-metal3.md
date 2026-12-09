# Session Log: Phase 4 Apple Metal 3 Optimization — `CloudsPass` (`2026-12-09`)

**Tool / Model:** Antigravity (`render-sky`, `gemini-flash-next`)
**Branch:** `antigravity/perf-736-render-clouds-phase4-metal3`
**Refs:** `#736`, `#2280`

## Summary

Profiled `CloudsPass` (`packages/render/src/clouds/pass.ts`) on real Apple Metal 3 (`channel: 'chromium'`, `timestamp-query`, `shader-f16`), ran clock-locked ABBA micro-ablations (R1–R4 + single-submit final verification), and landed precision-safe pure-`f32` algorithmic and occupancy optimizations delivering **-1.64% to -9.68%** paired Metal 3 wins with **100.00000% <= 1e-3** parity (`gt1e3 = 0`, `maxAbs = 0.000122`, `0` NaNs across all tested scenes).

## Real Apple Metal 3 X-Ray & Negative Results

1. **Pass Breakdown (`S1`–`S4`, Metal 3):** `clouds march` accounts for **~61%–71%** (`0.205–0.345 ms` at `1440p`) of `CloudsPass`, with `composite` (`0.050–0.056 ms`), `shadow map` (`0.044–0.047 ms`), and `reproject` (`0.042–0.045 ms`) accounting for the remainder.
2. **Light-March X-Ray (`X_nolight`):** Disabling the inner 3–6 step light-march loop cut `clouds march` by **-40.06%** (`0.420 -> 0.235 ms`), pinpointing the inner light loop as the dominant GPU bottleneck.
3. **`shader-f16` Rejection (R1):**
   - `M1_f16_light` (HDR light accumulation `~16.0` in `f16`) failed parity (`98.56166% <= 1e-3`, `gt1e3 = 159,069`, `maxAbs = 0.193359`).
   - `M2_f16_dens` (`shapeVal`/`d`/`dens`/`od` in `f16`) failed parity (`97.53851% <= 1e-3`, `gt1e3 = 272,221`).
   - `RC_f16` (`reproject` + `composite` `f16`) produced `0%` speedup (texture/blend bound).
4. **Workgroup Shape Sweep (R2–R3):** `@workgroup_size(8, 8, 1)` regressed (`+2.3%`), `(8, 4, 1)` was neutral/slightly slower (`+1.33%`), and `(32, 1, 1)` regressed severely (`+6.23%` to `+19.30%`, vertical 3D-texture locality loss). **`@workgroup_size(16, 2, 1)`** matched Apple GPU's 32-thread SIMD width with 2D tile locality, winning cleanly (`-5.25%` in R2, `0` parity diff).
5. **Detail-Light Removal & `w`-Prune Rejection (R2–R3):** Skipping `detailTex` on light step `k = 0` (`M_nodet_lgt`) broke parity (`65.624% <= 1e-3`, `maxAbs = 0.289`), and hoisting `segT`/`w` before the light loop (`M_w_prune`) added register dependency latency and slowed execution vs `M_exp2_hoist`.

## Changes Landed (`packages/render/src/clouds/`)

- `packages/render/src/clouds/pass.ts` (`CLOUD_MARCH_WGSL` + `#prepareComputeStep`):
  1. Switched `CLOUD_MARCH_WGSL` from `@workgroup_size(16, 4, 1)` to **`@workgroup_size(16, 2, 1)`** (1 SIMD-32 wave per workgroup + 2x finer vertical `marchWgY` horizon culling: `Math.ceil(marchRows / 2)`).
  2. Peeled light step `k = 0` (`sampleDensityWithWeather` with optional `detailTex` erosion) out of `for (var k: i32 = 1; k < lightSteps; k = k + 1)` and added coarse-only `sampleCoarseLightDensityUv` so steps `k >= 1` never carry `detailTex` branch/descriptor overhead and reuse pre-scaled `(baseSUv + sunSUv * lt)` weather coordinates.
  3. Hoisted `tJit0 = t0 + jit * dt`, `dSunRad = sunRadTop - sunRadBase`, `dAmb = skyTop - groundBounce`, and `sunSUv = sunDir.xy * CLOUD_SHAPE_INV_PERIOD`, and replaced `exp(...)` / `pow(...)` in `sunRadBase/Top` and `hifiCloudNearAerial` with hardware `exp2` / `exp2(log2(...))`.
- `packages/render/src/clouds/lifecycle.test.ts`: updated `@workgroup_size(16, 2, 1)` and expected `marchWgY` dispatch counts (`18` full `qH = 36`, `12` at `pitch = 0`).

## Verified Metal 3 Single-Submit ABBA & Parity (`verify-clouds-final.mjs`)

Comparing `HEAD` vs `origin/main` (`useHifi = 1`, single-submit `[A, B, B, A]` quads, `REPS = 8, QUADS = 12`, `arch: metal-3`, `gpuErrors: []`):

| Scenario | `origin/main` (ms) | `HEAD` (ms) | Paired Delta | Parity (`<= 1e-3`) | `gt1e3` | `maxAbs` | `nans` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `S1_1440_HERO_sky` (`2560x1440`) | `0.46484` | `0.42264` | **`-8.12%`** | `100.00000%` | `0` | `0.000122` | `0` |
| `S2_1440_LAPTOP_sky` (`2560x1440`) | `0.27309` | `0.25336` | **`-1.64%`** | `100.00000%` | `0` | `0.000122` | `0` |
| `S3_1440_HERO_fg65` (`2560x1440`, 65% fg) | `0.22941` | `0.20304` | **`-9.06%`** | `100.00000%` | `0` | `0.000122` | `0` |
| `S4_1080_LAPTOP_sky` (`1920x1080`) | `0.17125` | `0.14397` | **`-9.68%`** | `100.00000%` | `0` | `0.000122` | `0` |

## Checks Verified

- `pnpm exec biome check packages/render/src/clouds/ docs/log/2026-12-09-perf-736-render-clouds-phase4-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/clouds/` (`4/4` files, `42/42` tests)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts` on rebased `HEAD` (`origin/main` `70e9f3ca`): `5/5` PASS (`3.83s`, `encodeMs = 0.090`). *(Note: an earlier pre-rebase run on both `HEAD` and unmodified `origin/main` `70e9f3ca` observed an intermittent `restoredDiffs = 327` in `CloudsPass > wires CloudsPass cloud shadows into TerrainPass` at `pass.browser.test.ts:1078` due to async `TerrainPass` quality pipeline warmup after `r.setQuality('high') -> r.setQuality('low')`.)*
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/noise.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (`2/2` files, `2/2` tests PASS)
- `node tools/check/src/cli.ts` (`16/16` PASS)
- `pnpm --filter @arcward/web run build` (PASS)
