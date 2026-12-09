# 2026-12-08 — Fix post-pass collinear overflow, extreme log2/bin NaN/Infinity, and setDials/destroy guards (#970)

**Tool / model:** Antigravity (`gemini-4-neon-high`)  
**Issue:** #970 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-970-post-guards`

## What changed

1. **`isInsideStarDisc` collinear overflow (`packages/render/src/post/exposure.ts`):**
   - Normalized `rayDir` and `sunDir` by `rLen` and `sLen` before computing their dot product so large collinear vectors (e.g. `[1e200, 0, 0]`) evaluate `1.0` instead of `Infinity / Infinity = NaN`.
2. **Extreme `log2` range & overflowing bin sum guards (`packages/render/src/post/exposure.ts`):**
   - Added shared `resolveExposureBounds` and `clampPositiveExposure` helpers (used by both `computeHistogramTarget` and `ExposureStage.prepare`) clamping `minLog2Lum`/`maxLog2Lum` to `[-60, 60]` and positive exposure bounds to `[1e-30, 1e30]` so `Float32Array` uniform writes and CPU targets never overflow to `Infinity`.
   - Scaled huge finite bin counts by `1 / maxBin` in `computeHistogramTarget` whenever `rawTotal` overflows `Number.MAX_VALUE`, preserving exact percentile ratios and avoiding `Infinity - Infinity = NaN`.
3. **`PostPass.setDials` / `setExposureConfig` & `destroy()` handle cleanup (`packages/render/src/post/{pass,tonemap}.ts`):**
   - Skipped explicit `undefined` keys in `setDials` and `setExposureConfig` while still allowing explicit `whiteBalanceOverride: null`.
   - Cleared retained GPU references (`#outputTarget`, `#exposureOpts`, `#tonemapOpts`, `#standaloneOpts`, and `PostToneMapStage.#attachment.view`) in `destroy()`.
4. **Tests (`packages/render/src/post/{exposure,pass}.test.ts`):**
   - Added unit tests for collinear `1e200` star-disc checks, extreme `-2000..2000` log2 range + `1e308` histogram bin sums, `setDials` `undefined`/`null` handling, and finite `Float32Array` `ExposureStage` uploads.

## Checks

- `pnpm --filter @arcward/render test --project node src/post/` — `4/4` files, `36/36` tests passed (`179 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts` (`apple · metal-3`) — `1/1` file, `5/5` tests passed (`1.82 s`).
- `node tools/check/src/cli.ts && pnpm turbo run typecheck lint --affected` — `4/4` tasks passed (`970 ms`).
