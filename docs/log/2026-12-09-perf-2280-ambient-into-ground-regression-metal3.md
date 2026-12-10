# 2026-12-09 — `perf-2280-ambient-into-ground-regression-metal3`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-2280-ambient-into-ground-regression-metal3` (from `origin/main` `27040210`)
- **Refs:** `#736`, `#2280`
- **Owns:** `packages/render/src/ambient/*`, `docs/log/2026-12-09-perf-2280-ambient-into-ground-regression-metal3.md`

## Problem & Root Cause

Scoreboard v3 (`origin/antigravity/perf-2280-metal3-gpu-scoreboard-v3` `de2b9f72`, `#6791`) caught a `+44.6%` `gpu.ambient` regression on `into-ground-flagged-1440p` (`0.249 -> 0.360 / 0.563 ms`; `1080p` `0.196 / 0.329 ms`) after `#2438` (`ffda0ecd`):

1. **Workload profile (`into-ground`):** Camera faces a steep rocky wall (`0%` sky, `100%` `< fadeEnd 220m`, high crevice occlusion `m1 < 8.999`), activating the close-range `4`-step GTAO horizon path and full temporal bilateral pass across the entire frame.
2. **SIMT lane divergence in `sampleGtaoHorizon`:** `#2438`'s `if (hCos <= cosH)` early-exit diverged across corrugated rock faces, regressing close crevices (`into_ground_close_1440p` `V0 -> V1` `+12.79% med / +5.74% paired`).
3. **Scalar `(8, 8)` temporal bilateral pass:** `csTemporalBilateral` `motionTex` (`rg16float` `2560x1440`) + `historyPrev` accounted for `~77%` of `csTemporalBilateral` (`0.139 ms` / `0.181 ms` in R3 X-ray), amplified by an `(8, 8)` tile apron (`1.56x`) and scalar tap accumulation.

## Implementation (`O8_burst4`)

- [`packages/render/src/ambient/gtao.wgsl`](../../packages/render/src/ambient/gtao.wgsl):
  - Replaced `sampleGtaoHorizon` (with `if (hCos <= cosH)`) with branchless `evalGtaoTap(sampleCoord, d, ...)`.
  - Changed the GTAO step loop to 2-step 4-load parallel depth bursts (`for (; j + 1u < steps; j = j + 2u)` + `if (j < steps)` tail), issuing four `textureLoad(depthTex, cP0/cN0/cP1/cN1, 0)` loads back-to-back per 2-step `j` stride to overlap Metal 3 depth L2/DRAM latency.
  - Updated `csTemporalBilateral` to `@workgroup_size(16, 8)` with `tileAoZ: array<bilat_v2, 180>` (`720 B` when `shader-f16` is enabled, preserving conditional `enable f16; alias bilat_v2 = vec2<f16>;` in `buildGtaoShaderWgsl(hasF16)`), halving apron amplification (`1.56x -> 1.41x`) and doubling horizontal coalescing.
  - Vectorized axial and diagonal bilateral tap weights using `vec4<f32>` `exp2()` and `dot(axAo, axW) + dot(diAo, diW)` (removing `accumBilateralTap`).
- [`packages/render/src/ambient/pass.ts`](../../packages/render/src/ambient/pass.ts):
  - Updated `csTemporalBilateral` dispatch from `(groupsX, groupsY)` to `((halfW + 15) >> 4, groupsY)`.
- [`packages/render/src/ambient/gtao.test.ts`](../../packages/render/src/ambient/gtao.test.ts):
  - Updated structural WGSL assertions (`fn evalGtaoTap(`, `j + 1u < steps`, `array<bilat_v2, 180>`, `@workgroup_size(16, 8)`, `dot(axAo, axW) + dot(diAo, diW)`), preserving `buildGtaoShaderWgsl(false/true)` (`enable f16;` / `bilat_v2 = vec2<f16>`) tests.

### Rejected Variants (6-Round Metal 3 Ablation)

- `V5_half_linz`: rejected for visual divergence (`50,603` `diff`, `maxD=133`).
- `C5_steps8_12`: rejected for visual divergence (`43,548`–`340,918` `diff`, `maxD=119`).
- `C3_vec4_bilat_f16`: rejected for visual divergence and regression (`790`–`2,224` `diff`, `maxD=3`, `+0.76%..+10.33%` vs `V1`).
- `O3_sigma_early`: rejected for regression on `into_ground` (`+2.42%..+9.76%`).
- `O5_gtao16x4`: rejected for regression (`+7.41%..+9.61%`).
- Note on `O8_f32` vs `O8_f16`: keeping `buildGtaoShaderWgsl(enableF16)` (`bilat_v2 = vec2<f16>`) gave an extra `-6.17%` paired win on `into_ground_wall_1440p` in R6 with `diff=0, maxD=0`.

## Measurements

### Metal 3 Interleaved ABBA (`verify-ambient-final.mts`, `adapter: "metal-3", hasF16: true, hasTs: true, gpuErrors: []`, `BATCH=6, ROUNDS=16, WARMUP=4`)

| Scene | `vs_main` Parity | `vs_pre2438` (`76521251`) Parity | `selfCheck` | `main_vs_HEAD` (`med` / `paired`) | `pre2438_vs_HEAD` (`med` / `paired`) |
| --- | --- | --- | --- | --- | --- |
| `into_ground_wall_1440p` | `diff=0, gt1=0, gt2=0, maxD=0` | `diff=0, maxD=0` | `+1.64% med / +1.59% paired` | `0.3827 -> 0.3250 ms` (`-15.07% / -10.98%`) | `0.3884 -> 0.3122 ms` (`-19.61% / -11.46%`) |
| `into_ground_nomotion_1440p` | `diff=0, maxD=0` | `diff=0, maxD=0` | `-0.69% med / -1.36% paired` | `0.3902 -> 0.3266 ms` (`-16.31% / -12.05%`) | `0.4059 -> 0.3405 ms` (`-16.11% / -14.79%`) |
| `into_ground_close_1440p` | `diff=2, gt1=0, gt2=0, maxD=1` | `diff=2, gt1=0, gt2=0, maxD=1` | `+3.73% med / +2.33% paired` | `0.5096 -> 0.4246 ms` (`-16.67% / -15.27%`) | `0.5078 -> 0.4411 ms` (`-13.13% / -15.33%`) |
| `into_ground_wall_1080p` | `diff=0, maxD=0` | `diff=0, maxD=0` | `-6.91% med / +0.31% paired` | `0.2044 -> 0.1635 ms` (`-20.03% / -11.25%`) | `0.1858 -> 0.1565 ms` (`-15.76% / -14.42%`) |
| `hero_landscape_1440p` | `diff=0, maxD=0` | `diff=0, maxD=0` | `-1.89% med / -0.10% paired` | `0.1847 -> 0.1620 ms` (`-12.29% / -11.68%`) | `0.1889 -> 0.1580 ms` (`-16.37% / -16.54%`) |

### SwiftShader Fallback Parity (`verify-ambient-final.mts --swift`, `adapter: "swiftshader", hasF16: false, hasTs: true, gpuErrors: []`)

- `diff: 0, gt1: 0, gt2: 0, maxD: 0` across all `5/5` scenes vs both `origin/main` and `76521251`.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts`: PASS (`2/2` files, `11/11` tests, `Duration 2.13s`: `pass.browser.test.ts` `7/7` `303ms`, `wiring.browser.test.ts` `4/4` `658ms`, `[ambient.browser] flat-plane warm encode CPU = 0.010 ms (raw=0.010 ms, factor=1.00x)`, `[ambient.browser] footAo=0.737 openAo=1.000 behindEdgeAo=1.000`).
- `pnpm exec biome check`, `tsc --noEmit`, `vitest run --project node src/ambient/`, `node tools/check/src/cli.ts`, and `@arcward/web` build run cleanly after this log file.
