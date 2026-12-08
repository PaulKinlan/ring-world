# 2026-12-08: Fix render/post GPU lifecycle leaks, idle bloom VRAM, and non-finite guards (#698)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #698  
**Branch:** `antigravity/fix-698-render-post-guards`

## What was fixed

1. **`packages/render/src/post/bloom.ts` (`BloomPyramid` & helpers):**
   - Added `releaseTargets()` so `PostPass` frees all 11 `rgba16float` pyramid textures and 11 uniform buffers immediately when bloom is turned off.
   - Wrapped constructor GPU allocations (`#gateBaseBuf`, `#indirectBuf`) and `ensure()` pyramid allocations (`downTexs`, `upTexs`, `createdUniforms`) in `try/catch` so partial allocation failures destroy already-created GPU resources instead of leaking them.
   - Floored and validated `levels` (`Number.isFinite(levels) ? Math.min(Math.max(1, Math.floor(levels)), BLOOM_LEVELS) : BLOOM_LEVELS`) so `NaN` no longer crashes `prepare()` and fractional values no longer trigger per-frame reallocation.
   - Added `#destroyed` lifecycle guard and finite guards in `computeBloomMips`, `bloomUpsampleWeight`, `karisDownsampleCpu`, `ensure`, and `prepare`.
2. **`packages/render/src/post/exposure.ts` (`ExposureStage` & helpers):**
   - Wrapped `ExposureStage` constructor buffer allocations in `try/catch` cleanup on throw and added `#destroyed` guard.
   - Added finite guards across `exposureRangeForRing`, `histogramStrideForQuality`, `luminanceToBin`, `isInsideStarDisc`, `computeHistogramTarget`, and `ExposureStage.prepare` (including enforcing `minExposure <= maxExposure` to prevent WGSL `clamp` UB).
3. **`packages/render/src/post/tonemap.ts` (`PostToneMapStage` & helpers):**
   - Wrapped `PostToneMapStage` constructor `#paramsBuffer` allocation in `try/catch` cleanup on throw and added `#destroyed` guard.
   - Sanitized all inputs in `computeStarWhiteBalance`, `packTonemapParams`, and `evaluateTonemapCpu` so `NaN`/`Infinity` dials or HDR taps cannot enter the 128-byte uniform buffer or produce `NaN` output.
4. **`packages/render/src/post/pass.ts` (`PostPass`):**
   - Wrapped `PostPass.init()` stage construction in `try/catch { this.destroy(); throw err; }` so partial init never leaks earlier stages' GPU buffers.
   - Reclaimed idle bloom targets via `bloom.releaseTargets()` whenever `!bloomActive`.
   - Guarded `setBloomTuning`, `setFixedDt`, `#resolveDt`, and `encodePost` (`sourceWidth`/`sourceHeight`, `frameIndex`) against non-finite / non-positive inputs.
5. **`packages/render/src/post/workbench.ts`:**
   - Wrapped `expReadBuf` / `histReadBuf` diagnostic readback unmap and `readbackPending = false` reset in `finally` with `mapState === 'mapped'` checks so partial rejection never leaves a readback buffer permanently mapped.
6. **Tests:** Added regression tests across `pass.test.ts`, `bloom.test.ts`, `exposure.test.ts`, and `tonemap.test.ts`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/post/`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts`: PASS
