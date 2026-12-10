# 2026-12-09 — Atmosphere-Hifi Phase 5 Apple Metal 3 Pass Optimization (`#736`, `#2280`)

**Tool / Model:** Antigravity (`gemini-4-neon-high`, swarm worker `light`)  
**Branch:** `antigravity/perf-736-render-atmosphere-hifi-metal3`  
**Scope:** Strictly `packages/render/src/atmosphere-hifi/` + `docs/log/` (`0` edits to `packages/render/src/sky/`, `packages/render/src/frame/`, `packages/render/src/atmo-hifi-apply/`, `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`).

## Summary of Kept Metal 3 Wins (All `>= 5%`, `0` `gt1e3`, `0` NaNs, pure-`f32` preserved)

1. **`AtmosphereHifiPass` LUT compute stages (`lut-shaders.ts` + `pass.ts`):**
   - **`buildMultiScatter` (`32x32`):** Parallelized the 64 integration directions across `@workgroup_size(64, 1, 1)` with `dispatchWorkgroups(cfg.msSize, cfg.msSize)` (1 workgroup per texel; directions `0..31` upper hemisphere / `32..63` lower hemisphere aligned cleanly on Apple Silicon 32-lane SIMD boundaries) plus a 6-step `workgroupBarrier()` tree reduction (`msSharedL2`, `msSharedF`), hoisted scale-height reciprocals, linear `yCur` stepping, and native `exp2`. Preserves `safeExt` and `hifiSampleTransPreU(`.
     - **Metal 3 (`K=4` clock-locked ABBA):** `0.2842 ms -> 0.0476 ms` (**`-83.24%` p10 / `-83.22%` paired**, `maxAbs = 0.000122`, `0` `gt1e3`, `0` NaNs).
   - **`buildTransmittance` (`256x64`):** Hoisted `invRayHLog2`, `invMieHLog2`, `invOzW`, `ozPeak`, and `yStep`; linear `yCur` stepping; native `exp2`; deferred `* dt` until final optical-depth exponentiation.
     - **Metal 3 (`K=6` clock-locked ABBA):** `0.0350 ms -> 0.0309 ms` (**`-11.62%` p10 / `-11.61%` paired**, `maxAbs = 0.000488`, `0` `gt1e3`, `0` NaNs).
   - **`buildSkyView` (`192x96`):** Hoisted scale-height reciprocals, loop-invariant scattering terms (`rayPrSun`, `miePmSun`, `nightBase`), linearized quadratic `dt`/`tMid` recurrence, and native `exp2`. Preserves `safeExt` and `hifiSampleMsPreU(`.
     - **Metal 3 (`K=6` clock-locked ABBA):** `0.0921 ms -> 0.0853 ms` (**`-7.30%` p10 / `-7.40%` paired**, `maxAbs = 0.000122`, `0` `gt1e3`, `0` NaNs).

2. **`AtmosphereHifiApplyPass` (`apply.wgsl` + `apply-pass.ts`) — Coalescing into `HifiSkyPass`'s `depthReadOnly: true` TBDR Render Pass:**
   - Added `override HIFI_APPLY_HW_DEPTH: bool = false;` and gated `if (!HIFI_APPLY_HW_DEPTH && depth <= 0.0)` in `apply.wgsl` with zero additional vertex interpolators.
   - Kept `init()` creating exact 2 depthless pipelines (`'atmo-hifi apply'`, `'atmo-hifi apply (inside-air)'`) and kept standalone and writable-depth passes strictly depthless.
   - When `sharedColorPass` exposes `{ hasDepth: true, hasReadOnlyDepth: true }` (the live frame state immediately after `HifiSkyPass`), lazily creates and caches the `[ro-depth]` pipeline (`depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'not-equal' }`, `HIFI_APPLY_HW_DEPTH: 1`) so `AtmosphereHifiApplyPass` coalesces directly into `HifiSkyPass`'s open TBDR tile pass (eliminating the `rgba16float` store/load flush between `HifiSkyPass` and `AtmosphereHifiApplyPass` and rejecting sky pixels `depth == 0.0` in hardware Early-Z).
   - **Metal 3 (`K=4` clock-locked ABBA, 1-pass coalesced vs 2-pass split, all `maxAbs = 0`, `0` `gt1e3`, `0` NaNs):**

| Scenario | Split 2-pass Span p10 | Coalesced 1-pass p10 | p10 Delta | Paired Median | Parity |
| --- | ---: | ---: | ---: | ---: | --- |
| `1440p_sky60_f16` | `1.1316 ms` | `0.8197 ms` | **`-27.57%`** | **`-20.78%`** | `maxAbs = 0` (`0` `gt1e3`) |
| `1440p_sky60_f32` | `0.9242 ms` | `0.7264 ms` | **`-21.41%`** | **`-20.35%`** | `maxAbs = 0` (`0` `gt1e3`) |
| `1440p_sky40_f16` | `1.0818 ms` | `0.7284 ms` | **`-32.67%`** | **`-32.63%`** | `maxAbs = 0` (`0` `gt1e3`) |
| `1440p_sky0_f16` | `0.5831 ms` | `0.3349 ms` | **`-42.57%`** | **`-42.16%`** | `maxAbs = 0` (`0` `gt1e3`) |
| `1080p_sky60_f16` | `0.6576 ms` | `0.5288 ms` | **`-19.58%`** | **`-19.36%`** | `maxAbs = 0` (`0` `gt1e3`) |
| `1080p_sky60_f32` | `0.8725 ms` | `0.7082 ms` | **`-18.83%`** | **`-18.67%`** | `maxAbs = 0` (`0` `gt1e3`) |

3. **`HifiSkyPass` (`hifi-sky.wgsl`) — Bit-Exact Skip of Inner Arch Shading on Transparent Window Strips:**
   - Shared `(qx, qz, sNorm)` between `hskyShadeInnerArch` and `evalOneillWindowBand` (removing duplicate `hifiFastAtan2`) and skipped `hskyShadeInnerArch` on transparent window strips (`fract(fract(sNorm) * bandPairs) >= 0.5`) where `evalOneillWindowBand` discards `landCol`.
   - **Metal 3 (`K=4` clock-locked ABBA, all `maxAbs = 0`, `0` `gt1e3`, `0` NaNs):**
     - `banded_cylinder_1440_f16`: `1.3472 ms -> 1.1851 ms` (**`-12.03%` p10 / `-12.07%` paired**)
     - `banded_cylinder_1440_f32`: `1.3775 ms -> 1.1943 ms` (**`-13.30%` p10 / `-15.46%` paired**)
     - `banded_cylinder_1080_f16`: `0.7716 ms -> 0.6801 ms` (**`-11.86%` p10 / `-11.81%` paired**)
     - `banded_cylinder_1080_f32`: `0.9005 ms -> 0.7825 ms` (**`-13.10%` p10 / `-13.10%` paired**)
     - `great_noon_1440_f16`: `+0.64%` (`maxAbs = 0`)
     - `orbital_night_1440_f16`: `+0.04%` (`maxAbs = 0`)

## Rejected / Not Shipped (Empirical Metal 3 Discipline, `0` Churn)

- **`apply.wgsl` VS `textureDimensions(depthTex, 0)` (`@location(4) @interpolate(flat) depthDims`):** Regressed `+11.6%..+16.3%` across `1440p`/`1080p` on Metal 3 due to the extra vertex-to-fragment interpolator; rejected.
- **`apply-pass.ts` standalone read-only-depth render pass:** Opening a depth-attached render pass standalone (without coalescing from `HifiSkyPass`) regressed `+0.6%..+15.0%` paired because of redundant `depth32float` tile loading; kept standalone passes strictly depthless and enabled `[ro-depth]` strictly for coalesced `hasReadOnlyDepth === true` passes.
- **`hifi-sky.wgsl` VS `svUvXform` (`@location(4) @interpolate(flat)`):** Regressed `great_noon_1440` (`+2.61%`, `14` `gt1e3`) and `orbital_night_1440` (`+1.92%`); rejected.
- **`froxel.wgsl` `exp2`:** Measured `-1.11%` p10 / `-1.38%` paired (`< 5%` Pareto); left untouched (`0` churn).

## Verification

- **Real Apple Metal 3 Hardware GPU (`hasF16 = true`, `timestamp-query`, `0` GPU errors):** R1 & R2 clock-locked ABBA benchmarks (`1440p` & `1080p`, `f16` & `f32`) + single-file `chromium-isolated --no-file-parallelism` WebGPU tests:
  - `src/atmosphere-hifi/pass.browser.test.ts`: **9/9 PASS** (`golden: 0.02% pixels differ`, closed cylinder end caps & grazing-ray continuity pass).
  - `src/wgsl/wgsl-compile.browser.test.ts`: **1/1 PASS**.
- **Static & Node Gates:** `biome check` (`26` files, `0` errors), `tsc --noEmit` (`0` errors), `vitest --project node src/atmosphere-hifi/` (`6/6` files, `34/34` tests PASS), `node tools/check/src/cli.ts` (`17/17`), `pnpm --filter @arcward/web run build`, clean `git merge-tree --write-tree origin/main HEAD`.
