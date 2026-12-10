# 2026-12-09 — Phase-4 Real Apple Metal 3 X-Ray & Optimization (`WaterCausticsPass` + Pareto Audit of `RimAurora`, `RimMeteors`, `CoastalSurf`)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), role `player-controller`
- **Issue Refs:** `Refs #736, #2280`
- **Branch:** `antigravity/perf-736-render-water-caustics-metal3` (off `origin/main` `0e7a344f`)
- **Hardware:** Apple Silicon GPU (`vendor: apple`, `architecture: metal-3`, `shader-f16: true`, `timestamp-query: true`, `gpuErrors: []`)

## Summary

Ran serialized, clock-locked interleaved `[A, B, B, A]` GPU timestamp ABBA benchmarks (`16` repeats after `3` warmups, `2560x1440` and `1920x1080`, both `live_f16` and `fallback_f32`) plus `256x256` `rgba16float` pixel parity checks (`>= 99.99% <= 1e-3`, `0` NaNs) across 4 disjoint render passes:

1. **`WaterCausticsPass` (`packages/render/src/water-caustics/`) — KEPT (`-10.79%` `1440p f16` / `-10.54%` `1080p f16`, `-8.29%` `1440p f32` / `-7.78%` `1080p f32` @ `100.0000% <= 1e-3`):**
   - Collapsed the 3 rotated 2D coordinate frames in `water-caustics.wgsl` into 5 pre-composed wave vectors (`WC_KA1`, `WC_KA2`, `WC_KB1`, `WC_KB2`, `WC_KC`) so all 5 harmonic phases compute in 5 `dot()` FMAs instead of 18 multiplies per RGB channel.
   - Replaced 3 separate `evalCausticLattice()` calls (`15` SFU `sin`/`cos` per pixel) with 1 center-phase evaluation (`10` SFU `sin`/`cos`) plus exact trigonometric angle-addition for chromatic R (`+disp`) and B (`-disp`), where the dispersion phase shifts `cos(d)`/`sin(d)` depend solely on uniform `wc.sunDir.xy` (automatically hoisted to Metal 3's uniform preamble).
   - Hoisted per-instance constant `depthNorm`, `waterAbs * wc.sunTint.rgb * (weight * wc.params.y * 0.22)`, and `envBase = weight * wc.params.y` from `@fragment` into `@vertex` via `@interpolate(flat) colorGain: wcvec3` and `@interpolate(flat) envBase: wcf16`.
   - Vectorized all 3 chromatic channels into `evalCausticFilaments3(a, b, c)` in `wcf16`/`wcvec3` (`f16` dual-issue on `shader-f16` adapters while preserving pure-`f32` fallback), keeping zero `discard;`, zero power calls, zero derivatives, and exact `0`-byte `reducedMotion` freeze.
   - Upgraded `water-caustics/pass.ts` coalesced and standalone `beginRenderPass` paths to 5-arg `applySharedColorViewport(..., targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` inside nested `try/finally`, with unit regression assertions (`pass.test.ts`) and dual `f32`/`f16` shader compilation checks (`pass.browser.test.ts`).
2. **`RimAuroraPass` (`packages/render/src/rim-aurora/`) — PARETO-OPTIMAL (`0` churn, untouched):**
   - Already uses `AU_USE_HW_EARLY_Z` (`depthReadOnly: true`, `depthCompare: 'greater-equal'`, `0` `textureLoad`s), `auSinT2` zero-SFU Remez degree-5, `auf16`/`auvec3`/`auvec4` varyings, `auroraPaletteColor` in `auf16`, and 5-arg `applySharedColorViewport` on both paths. Best parity-safe candidate (`A3_keepdisc_opt`) measured `-0.16%` (`1440p f16`) / `+0.18%` (`1080p f16`), well under the `>= 5%` threshold. Removing `discard;` regressed (`+0.84%..+1.48%`) because Apple Metal 3 TBDR already uses Early-Z when `depthWriteEnabled: false` and `discard;` skips tile-buffer blend ROP writes.
3. **`RimMeteorsPass` (`packages/render/src/rim-meteors/`) — PARETO-OPTIMAL (`0` churn, untouched):**
   - Baseline across 32 wide streaks at `2560x1440` is already `0.022 ms` (`22 us`, with `X_noop` ALU fraction only `13.5%` = `~3 us`). All tested candidates (`M1_nodisc_only`, `M2_nodisc_f16_exp2`, `M3_keepdisc_opt`) measured between `-1.24%` and `+2.70%`.
4. **`CoastalSurfPass` (`packages/render/src/coastal-surf/`) — PARETO-OPTIMAL (`0` churn, untouched):**
   - `X_noop` ALU fraction is `21.35%` (`0.404 -> 0.318 ms`; `78.65%` raster/blend ROP across 192 shoreline ribbons & spray plumes). Parity-safe (`>= 99.99% <= 1e-3`) candidates hoisting all per-instance roller cycle math into `@vertex`, switching to division-free `exp2`, zero-SFU Remez sine, and `discard;` (`CS3`/`CS4`) topped out at `-2.31%` (`1440p f16`) / `-2.29%` (`1080p f16`) and `-2.68%` (`1440p f32`) / `-2.65%` (`1080p f32`). Even `f16`-precision `exp2` (`CS2`, parity `99.13%` < threshold) only reached `-3.96%` / `-4.00%`.

## Real Apple Metal 3 X-Ray & Interleaved ABBA Measurements

### Round 1 (`ablate-amcs-r1.mjs`, `apple metal-3`, `hasF16: true`, `gpuErrors: []`)

| Pass | Mode | Variant | 1440p Base -> Cand (Delta) | 1080p Base -> Cand (Delta) | `rgba16float` `<= 1e-3` | Max Diff | NaNs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `WaterCaustics` | `f16` | `X_noop` (ALU ceiling) | `0.4874 -> 0.3454 ms` (`-29.13%`) | `0.2870 -> 0.2018 ms` (`-29.67%`) | — | — | 0 |
| **`WaterCaustics`** | **`f16`** | **`WC1_add_sfu_f16`** | **`0.6406 -> 0.5717 ms` (`-10.76%`)** | **`0.3750 -> 0.3349 ms` (`-10.70%`)** | **`100.0000%`** | **`9.77e-4`** | **0** |
| `WaterCaustics` | `f16` | `WC2_remez_add_f16` | `0.6571 -> 0.5969 ms` (`-9.16%`) | `0.3865 -> 0.3510 ms` (`-9.18%`) | `99.9954%` | `1.59e-3` | 0 |
| **`WaterCaustics`** | **`f32`** | **`WC1_add_sfu_f16`** | **`0.6791 -> 0.6241 ms` (`-8.09%`)** | **`0.3990 -> 0.3666 ms` (`-8.11%`)** | **`100.0000%`** | **`2.44e-4`** | **0** |
| `WaterCaustics` | `f32` | `WC2_remez_add_f16` | `0.7073 -> 0.6674 ms` (`-5.65%`) | `0.4171 -> 0.3936 ms` (`-5.63%`) | `100.0000%` | `2.44e-4` | 0 |
| `RimAurora(eZ=1)` | `f16` | `X_noop` | `0.2933 -> 0.2211 ms` (`-24.63%`) | `0.1701 -> 0.1284 ms` (`-24.52%`) | — | — | 0 |
| `RimAurora(eZ=1)` | `f16` | `A1_nodisc_f32` | `0.4487 -> 0.4544 ms` (`+1.27%`) | `0.2583 -> 0.2604 ms` (`+0.84%`) | `99.9992%` | `1.95e-3` | 0 |
| `RimAurora(eZ=1)` | `f16` | `A2_nodisc_f16` | `0.4393 -> 0.4397 ms` (`+0.08%`) | `0.2535 -> 0.2529 ms` (`-0.24%`) | `97.3446%` | `4.88e-3` | 0 |
| `RimAurora(eZ=0)` | `f16` | `A2_nodisc_f16` | `0.5220 -> 0.5245 ms` (`+0.48%`) | `0.3047 -> 0.3027 ms` (`-0.65%`) | `97.3446%` | `4.88e-3` | 0 |
| `RimMeteors` | `f16` | `X_noop` | `0.0256 -> 0.0221 ms` (`-13.52%`) | `0.0200 -> 0.0168 ms` (`-15.88%`) | — | — | 0 |
| `RimMeteors` | `f16` | `M1_nodisc_only` | `0.0225 -> 0.0226 ms` (`+0.23%`) | `0.0273 -> 0.0276 ms` (`+1.01%`) | `100.0000%` | `0` | 0 |
| `RimMeteors` | `f16` | `M2_nodisc_f16_exp2` | `0.0220 -> 0.0217 ms` (`-1.24%`) | `0.0266 -> 0.0264 ms` (`-1.05%`) | `97.9958%` | `5.86e-3` | 0 |
| `CoastalSurf` | `f16` | `X_noop` | `0.4041 -> 0.3178 ms` (`-21.35%`) | `0.2328 -> 0.1831 ms` (`-21.35%`) | — | — | 0 |
| `CoastalSurf` | `f16` | `CS1_hoist_exp2_f16` | `0.5375 -> 0.5181 ms` (`-3.62%`) | `0.3107 -> 0.2989 ms` (`-3.79%`) | `99.1741%` | `5.86e-3` | 0 |
| `CoastalSurf` | `f16` | `CS2_hoist_exp2_remez_f16` | `0.5345 -> 0.5133 ms` (`-3.96%`) | `0.3083 -> 0.2960 ms` (`-4.00%`) | `99.1348%` | `5.86e-3` | 0 |

### Round 2 (`ablate-amcs-r2.mjs`, `apple metal-3`, `hasF16: true`, `gpuErrors: []`)

| Pass | Mode | Variant | 1440p Base -> Cand (Delta) | 1080p Base -> Cand (Delta) | `rgba16float` `<= 1e-3` | Max Diff | NaNs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **`WaterCaustics`** | **`f16`** | **`WC1_quad_nodisc` (SHIPPED)** | **`0.6410 -> 0.5718 ms` (`-10.79%`)** | **`0.3766 -> 0.3369 ms` (`-10.54%`)** | **`100.0000%`** | **`9.77e-4`** | **0** |
| `WaterCaustics` | `f16` | `WC1_quad_disc` | `0.6525 -> 0.5879 ms` (`-9.90%`) | `0.3825 -> 0.3454 ms` (`-9.71%`) | `100.0000%` | `9.77e-4` | 0 |
| `WaterCaustics` | `f16` | `WC1_quad_gapdisc` | `0.6748 -> 0.6221 ms` (`-7.82%`) | `0.3961 -> 0.3661 ms` (`-7.59%`) | `100.0000%` | `9.77e-4` | 0 |
| `WaterCaustics` | `f16` | `WC1_oct_nodisc` (8-vert strip) | `0.6343 -> 0.5619 ms` (`-11.41%`) | `0.3716 -> 0.3298 ms` (`-11.24%`) | `99.9699%` | `2.69e-3` | 0 |
| **`WaterCaustics`** | **`f32`** | **`WC1_quad_nodisc` (SHIPPED)** | **`0.6803 -> 0.6240 ms` (`-8.29%`)** | **`0.4004 -> 0.3692 ms` (`-7.78%`)** | **`100.0000%`** | **`2.44e-4`** | **0** |
| `CoastalSurf` | `f16` | `CS3_hoist_exp2_f32_disc` | `0.5570 -> 0.5459 ms` (`-1.99%`) | `0.3210 -> 0.3149 ms` (`-1.90%`) | `99.9969%` | `3.91e-3` | 0 |
| `CoastalSurf` | `f16` | `CS4_hoist_exp2_remez_f32_disc` | `0.5527 -> 0.5400 ms` (`-2.31%`) | `0.3185 -> 0.3112 ms` (`-2.29%`) | `99.9958%` | `3.91e-3` | 0 |
| `CoastalSurf` | `f32` | `CS4_hoist_exp2_remez_f32_disc` | `0.5362 -> 0.5219 ms` (`-2.68%`) | `0.3096 -> 0.3014 ms` (`-2.65%`) | `100.0000%` | `4.88e-4` | 0 |
| `RimAurora` | `f16` | `A3_keepdisc_opt` | `0.4405 -> 0.4398 ms` (`-0.16%`) | `0.2552 -> 0.2556 ms` (`+0.18%`) | `100.0000%` | `9.77e-4` | 0 |
| `RimAurora` | `f32` | `A3_keepdisc_opt` | `0.4962 -> 0.4956 ms` (`-0.13%`) | `0.2851 -> 0.2839 ms` (`-0.41%`) | `100.0000%` | `9.77e-4` | 0 |
| `RimMeteors` | `f16` | `M3_keepdisc_opt` | `0.0228 -> 0.0232 ms` (`+1.39%`) | `0.0163 -> 0.0168 ms` (`+2.70%`) | `100.0000%` | `0` | 0 |
| `RimMeteors` | `f32` | `M3_keepdisc_opt` | `0.0226 -> 0.0226 ms` (`-0.06%`) | `0.0162 -> 0.0163 ms` (`+0.49%`) | `100.0000%` | `0` | 0 |

## Verification

- `biome check` (`packages/render/src/water-caustics/{pass.ts,pass.test.ts,pass.browser.test.ts}`): PASS (`3/3`, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/water-caustics/pass.test.ts`: PASS (`1/1` file, `3/3` tests).
- Real Apple Metal 3 `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/water-caustics/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (`2/2` files, `2/2` tests in `1.57s`; `water-caustics` 1080p high warm CPU `0.035 ms`, `f16=true`, `patches=128`, `cacheHit=true`, `sw=false`).
- `node tools/check/src/cli.ts`: PASS (`17/17`).
- `pnpm --filter @arcward/web run build`: PASS.
- `#8544` IP audit across all changed files and log: `0` hits.
