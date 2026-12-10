# Wave 59 Apple Metal 3 Optimization Log: `render/clouds`, `render/post` & `render/post/tonemap`

- **Tool / Model:** Antigravity (`render-sky`)
- **Branch:** `antigravity/perf-736-render-clouds-post-tonemap-metal3`
- **Base:** `origin/main` (`d8cd9d026d12662c656d609cac0daf2a50c2cb69`)
- **Refs:** `#736`, `#2280`
- **Scope:**
  - Modified:
    - `packages/render/src/post/exposure.wgsl`
    - `packages/render/src/post/exposure.ts`
    - `packages/render/src/post/exposure.test.ts`
  - Added:
    - `docs/log/2026-12-09-perf-736-render-clouds-post-tonemap-metal3.md`
  - Left untouched (`0` `.wgsl` / `.ts` churn after empirical Metal 3 Pareto checks and recent `origin/main` landings `d8cd9d026` / `dba6a4c29`): `packages/render/src/clouds/*`, `packages/render/src/post/bloom.*`, `packages/render/src/post/tonemap.*`, `packages/render/src/post/pass.*`, `packages/core`, `pnpm-lock.yaml`.

## Summary of Changes

1. **`packages/render/src/post/exposure.wgsl` (`csHistogram`):**
   - Reshaped `@workgroup_size(16, 16, 1)` (256 threads, 1 sample/thread) to `@workgroup_size(16, 2, 1)` (32 threads = 1 Apple SIMDgroup) with a `1x8` vertical pixel loop (`oy = 0..7`, `basePy = gid.y * (8u * stride)`), preserving the exact `16x16` sample tile coverage per workgroup (`HISTOGRAM_WORKGROUP_X = 16`, `HISTOGRAM_WORKGROUP_Y = 16`, zero CPU dispatch change) and preserving exact `isPixelInStarCone`, `stride`, `texDims`, `width`, and `height` bounds clamps (`#1671`).
   - Replaced the single-element clear/flush branch (`if (li < HISTOGRAM_BINS)`) with two unrolled 32-thread SIMDgroup stores/loads (`li` and `li + 32u`) across the 64 `localHist` shared bins, eliminating barrier-wrapped loop/branch overhead.
   - Hoisted loop-invariant uniform fields (`wgCheckStar`, `params.logRange.xz`, `params.star.xyzw`) before the `oy` loop and coalesced consecutive equal-bin increments in registers (`lastBin`/`lastCnt`) before issuing `atomicAdd(&localHist[lastBin], lastCnt)`.
2. **`packages/render/src/post/exposure.ts` & `packages/render/src/post/exposure.test.ts`:**
   - Added clarifying comment on `HISTOGRAM_WORKGROUP_X` / `HISTOGRAM_WORKGROUP_Y` describing `(16, 2, 1) x 1x8` tile coverage.
   - Added unit test verifying `@workgroup_size(16, 2, 1)`, 2x32 clear/flush, `1x8` loop + coalescing, and 1-to-1 sample coordinate bijection across odd sizes (`1279x721` stride `1` & `3`) and `2560x1440` stride `2`.

## Apple Metal 3 Clock-Locked ABBA Measurements

All measurements used balanced `K`-amplified `[A,B,B,A]/[B,A,A,B]` quads (`QUADS = 10`) inside single `GPUCommandEncoder` submissions after an 8-pass warm-up (`disable_timestamp_query_quantization`, `adapter: "metal-3"`, `hasF16: true`, `gpuErrors: []`).

### Kept Winner (`>= 5%` verified): `post/exposure.wgsl` (`wg16x2_1x8`)

- **Sky + terrain horizon scene (`xray-wave59-r4.json`, vs alternative `wg8x4_2x4` and `wg16x4_1x4` shapes):**
  - `1440p` (`stride = 1`): `0.1672 -> 0.0755 ms` (**`-54.81%` paired**, `-54.83%` p10, `histDiff: 0`; vs `wg8x4_2x4`: `-58.90%`, `wg16x4_1x4`: `-49.39%`)
  - `1440p` (`stride = 2`): `0.0432 -> 0.0209 ms` (**`-51.59%` paired**, `-51.66%` p10, `histDiff: 0`; vs `wg8x4_2x4`: `-25.81%`, `wg16x4_1x4`: `-48.40%`)
  - `1080p` (`stride = 1`): `0.0953 -> 0.0443 ms` (**`-53.53%` paired**, `-53.66%` p10, `histDiff: 0`; vs `wg8x4_2x4`: `-57.67%`, `wg16x4_1x4`: `-48.63%`)
  - `1080p` (`stride = 2`): `0.0257 -> 0.0133 ms` (**`-48.37%` paired**, `-48.36%` p10, `histDiff: 0`; vs `wg8x4_2x4`: `-24.15%`, `wg16x4_1x4`: `-46.30%`)
- **Post-rebase live `verify-wave59-live.mjs` vs `origin/main:packages/render/src/post/exposure.wgsl` (with active star-cone exclusion inside center tiles, `gpuErrors: []`):**
  - `1440p s=1` (`3,686,400` samples): `0.1557 -> 0.0793 ms` (**`-49.10%` paired**, `-49.11%` p10, `histDiff: 0`)
  - `1440p s=2` (`921,600` samples): `0.0380 -> 0.0333 ms` (**`-12.41%` paired**, `-12.53%` p10, `histDiff: 0`, `ExposureStage.stateBuffer = [0.111736, 1, 0.111736, 1.605445]`)
  - `1080p s=1` (`2,073,600` samples): `0.0865 -> 0.0469 ms` (**`-45.81%` paired**, `-45.88%` p10, `histDiff: 0`)
  - `1080p s=2` (`518,400` samples): `0.0215 -> 0.0205 ms` (`-4.75%` paired, `-4.93%` p10, `histDiff: 0`)
  - `odd 1279x721`: `histDiff: 0` on `s=1` (`922,159` samples, `stageState = [0.111736, 0.111736, 0.111739, 1.605444]`), `s=2` (`231,040` samples), and `s=3` (`102,907` samples).

### Empirical Pareto / Reverted Probes (`< 5%` on Metal 3 -> `0` `.wgsl` edits)

- `clouds/march` (`CLOUD_MARCH_WGSL`, dense horizon `cov=0.72` `0.1704 ms` @ `1440p`, `0.0812 ms` @ `1080p`):
  - `f16` shade accumulator (`xray-wave59-r4.json`): `-2.17%` paired @ `1440p` (`0.1704 -> 0.1668 ms`, `99.9935%`, `maxD=0.001953`, `nans=0`) and `-1.42%` @ `1080p` standard (`0.0286 -> 0.0282 ms`, `xray-wave59-r2.json`).
  - Lazy shading init (`xray-wave59-r4.json`): `+4.45%` @ `1440p` / `+4.35%` @ `1080p` / `+2.80%` `hifi` @ `1440p`.
  - Workgroup variants (`xray-wave59-r2.json`): `wg8x4` `+0.59%`, `wg16x4` `+10.14%`.
- `clouds/reproject`: `0.0147 ms` @ `1440p` (AA null `-0.13%`), `0.0092 ms` @ `1080p` (AA null `-0.26%`) in `xray-wave59-r2.json`; already memory/dispatch-bound.
- `clouds/composite` (`xray-wave59-r4.json` & `xray-wave59-r2.json`): `textureGather` (`gather_f32`: `+0.05%` @ `1440p`, `-0.05%` @ `1080p`; `gather_f16`: `-0.01%` @ `1440p`, `-0.03%` @ `1080p`; `f16_unroll`: `+0.02%` @ `1440p`, `+0.03%` @ `1080p`), strictly BW/ROP-bound.
- `clouds/shadowmap` (`xray-wave59-r2.json`): `0.0080 ms`, `exp2` `+0.21%` paired.
- `post/bloom` (`xray-wave59-r2.json`): `csDownFused` (`0.0365 ms` @ `1440p`, `0.0214 ms` @ `1080p`), `tile16` `-0.05%` / `+0.01%` (`99.7597%` parity), `bloom_tail` (`0.0155 ms` @ `1440p`, `0.0104 ms` @ `1080p`).
- `post/tonemap` (`xray-wave59-r2.json`): `0.0750 ms` @ `1440p` (AA `+0.05%`), `0.0939 ms` @ `1080p` (AA `-0.06%`).

## Final Verification (Post-Rebase on `origin/main` `d8cd9d026`)

- Metal 3 live verification (`verify-wave59-live.mjs`): `gpuErrors: []`, `histDiff: 0` across all 7 resolution/stride checks, `ExposureStage` state finite.
- Sequential `chromium-isolated --no-file-parallelism` suites:
  - `src/post/pass.browser.test.ts`: `6/6` passed (`1.47s`)
  - `src/clouds/pass.browser.test.ts`: `6/6` passed (`2.71s`, `f16=true`, `sw=false`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` passed (`1.18s`)
- Off-GPU suite checks (`biome check src/post/exposure.ts src/post/exposure.test.ts`, `tsc --noEmit`, `@arcward/render` `vitest run --project node` `277/277` files / `1,743/1,743` tests, `tools/check` `17/17`, `@arcward/web` Vite build `2,046` modules) verified on final commit SHA.
