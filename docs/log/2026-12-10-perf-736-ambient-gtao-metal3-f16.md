# Log: Apple Metal 3 `shader-f16` GTAO & Temporal Bilateral Pass (`Refs #736`)

- **Tool / Agent:** `[antigravity gemini-4-neon-high]` (`light`)
- **Date:** `2026-12-10`
- **Branch:** `antigravity/perf-736-ambient-gtao-metal3-f16`
- **Scope (`4` files, strict `packages/render/src/ambient/` + log):**
  - `packages/render/src/ambient/pass.ts`
  - `packages/render/src/ambient/gtao.wgsl`
  - `packages/render/src/ambient/gtao.test.ts`
  - `docs/log/2026-12-10-perf-736-ambient-gtao-metal3-f16.md`

## What Changed

1. **Conditional `shader-f16` WGSL aliases (`packages/render/src/ambient/pass.ts`, `gtao.wgsl`):**
   - Added `gt_f`, `gt_v2`, `gt_v3`, and `gt_v4` aliases (defaulting to `f32`/`vecN<f32>`) alongside `bilat_v2`.
   - Updated `buildGtaoShaderWgsl(enableF16)` to substitute `gt_f`, `gt_v2`, `gt_v3`, `gt_v4`, and `bilat_v2` with their `f16` / `vecN<f16>` equivalents when `enableF16` is `true`, leaving a zero-overhead `f32` fallback path when `shader-f16` is unavailable or fails async pipeline compilation.

2. **`csGtao` unit-normal, slice-rotation & horizon math in `f16` (`packages/render/src/ambient/gtao.wgsl`):**
   - Converted bounded trigonometric/unit-vector operations (`fastAcos`, `integrateHalfArcTrig`, `safeNormalize3H`, `evalGtaoTap` horizon cosine/distance fade, slice rotation `omega`/`dRot`, `sliceAxis`, `orthoDir`, `projN`, `cosGamma`, `cosH1`/`cosH2`, `sliceVis`, `projNLen`) to `gt_*`.
   - Preserved `f32` precision for depth reconstruction, camera-relative positions `P`, tap deltas `diff` / `dist2`, world radius comparisons, `visSum`/`weightSum` final slice accumulation, and `rawAo` grading (`exp2(log2(...))`) so large world coordinates (`> 65504.0` binary16 limit) and long-range distance falloffs never overflow or quantize.
   - Used FTZ-safe normal/projection guards (`1e-4`, `1e-3`, above the `6.1e-5` binary16 normal floor) and `nLimit = gt_f(HALF_PI - 2e-3)` (`HALF_PI - 1e-4` rounds to `HALF_PI` in binary16).

3. **`csTemporalBilateral` AO blending in `f16` while keeping `m1`/`m2`/`centerZ` in `f32`:**
   - Converted spatial AO tap reads (`axAo`, `diAo`), spatial Gaussian weights (`axW`, `diW`), neighborhood clamp inputs (`axC`, `diC`), `spatialAo`, and `finalAo` blending to `gt_*`.
   - Kept `centerZ`, `axDz`/`diDz`, `m1` (`m1 < 8.999` rounds to `9.0` in binary16), `m2` (`m2 - mean^2` variance cancellation), and static camera reprojection in `f32`.
   - Left `packages/render/src/ambient/horizon.wgsl` in `f32` intentionally: it is an offline tile baker handling slopes up to `1e4` (`1e8` squared, above binary16 max).

4. **Tests (`packages/render/src/ambient/gtao.test.ts`):**
   - Extended `buildGtaoShaderWgsl(false|true)` substring verification across `gt_f`, `gt_v2`, `gt_v3`, `gt_v4`, `bilat_v2`, and `safeNormalize3H`.
   - Added IEEE binary16 + flush-to-zero (FTZ) numerical parity test covering `safeNormalize3H`, `fastAcos`, `integrateHalfArcTrig`, `nLimit`, and the `m1 < 8.999` clear-sky fast path (`maxArcDiff <= 4e-3`, 0 NaNs/Infs).

## Checks & Measurements

- **Off-GPU checks:**
  - `pnpm exec biome check --write packages/render/src/ambient`: passed (`14` files, `0` unformatted diffs).
  - `pnpm --filter @arcward/render run typecheck`: passed (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node --repeats 5 src/ambient/`: `4/4` files, `31/31` tests passed x5.
  - `pnpm --filter @arcward/render run test:node`: `294/294` files passed (`2042/2042` tests in `5.44 s`).
  - `node tools/check/src/cli.ts`: `17/17` repo checks passed.
- **On-GPU checks & paired Apple Metal 3 benchmark (`pending [gpu-lock]`):**
  - `pass.browser.test.ts` & `wiring.browser.test.ts`: pending `[gpu-lock]`.
  - Paired Metal 3 `pnpm bench` (`origin/main` vs branch): pending `[gpu-lock]`.
