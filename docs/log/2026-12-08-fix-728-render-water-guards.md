# 2026-12-08: Fix render/water mid-init GPU leaks, cache capacity & partial-init cleanup, and non-finite guards (#728)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #728  
**Branch:** `antigravity/fix-728-render-water-guards`

## What was fixed

1. **`packages/render/src/water/pass.ts` (`WaterPass`):**
   - Added monotonic `#initGen` cancellation fence across `await Promise.all([createRenderPipelineAsync x 3])` and moved heavy GPU allocations (`GpuWaterTileCache`, 5 GPU buffers, dummy & fallback probe textures) after the `await` inside `try/catch { this.destroy(); throw err; }` so mid-`init()` `destroy()` allocates zero resources / leaves no zombie pipelines, and partial failures clean up every created texture/buffer.
   - Cleared `#sampler`, `#layout`, `#underwaterLayout`, `#ring`, `#lastUnderwaterDepthM`, and `#indexCount` in `destroy()`.
   - Guarded constructor options (`windWaveGain`, `farFadeStartM`, `farFadeEndM`, `flowCycleS`, `flowStrengthM`, `cacheCapacity`), setters (`setWindWaveGain`, `setFarFade`, `setUnderwaterDepth`, `setAnimationTime`), and `encode()`/`#prepareFrame()` (`circumferenceM`, `origin`, `timeS`, `subDepth`, underwater params) against `NaN`/`Infinity`. Kept `DEFAULT_RAPIDS_TUNING` and `RapidsTuning` signatures unchanged for PR #412 compatibility.
2. **`packages/render/src/water/tiles.ts` (`GpuWaterTileCache`, `packWaterTileData`, `waterCacheCapacity`):**
   - Floored and validated `capacity` and `maxArrayLayers` so `NaN`/fractional capacity never throws `RangeError: Invalid array length`.
   - Wrapped `surfaceBedTex`/`metaTex` creation in `try/catch` cleanup on throw and added `#destroyed` guard so post-`destroy()` `upsert()` is a no-op (`-1`).
   - Sanitized `NaN` bed heights in `packWaterTileData` and non-finite coordinates/circumference in `sampleSubmersionDepth`.
3. **`packages/render/src/water/math.ts`:**
   - Added finite guards across `flowPhase`, `beerLambertTransmittance`, `waterFresnel`, `evaluateGerstner`, `computeFoamFactor`, `encodeCoarseWaterDepth`, `decodeCoarseWaterDepth`, and `packWaterLook`.
4. **Tests:** Added `packages/render/src/water/pass.test.ts` and extended `tiles.test.ts` and `math.test.ts`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render run typecheck && lint`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: PASS
