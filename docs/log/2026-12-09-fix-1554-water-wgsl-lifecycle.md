# 2026-12-09 — Fix WaterPass WGSL eager-select inverseSqrt(0) UB, normalize NaN & internalSize guards, and standalone beginRenderPass view leaks (#1554)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1554
- **Branch:** `antigravity/fix-1554-water-wgsl-lifecycle`

## What changed
- `packages/render/src/water/water.wgsl`:
  - Added `safeNormalizeWater(v, fallback)` (`inverseSqrt(max(len2, 1e-8))` + `select(..., len2 > 1e-8)`) eliminating eager-`select()` `inverseSqrt(0.0)` UB on `frame.sunDir.xyz` and guarding all 4 `normalize(...)` calls (`waveN`, `worldN`, `evaluateSurfaceDetail`, `evaluatePrepassWaterNormal`) against zero-length NaNs.
  - Updated `invInternal` guard to verify both `frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5`.
- `packages/render/src/water/pass.ts`:
  - Moved `#colorAttachment.view`/`#uwColorAttachment.view` assignment and both standalone `beginRenderPass(...)` calls inside `try/finally` (`pass?.end()` / `uwPass?.end()` + unconditional view clearing).
  - Updated `#applyCoalescedViewport` to validate `Number.isFinite(internalWidth/Height) && >= 1` before overriding `ctx.width`/`ctx.height`.
- `packages/render/src/water/pass.test.ts`:
  - Added regression tests covering `safeNormalizeWater` & `internalSize.y > 0.5` WGSL guards, standalone `beginRenderPass` throw view cleanup on both surface & underwater passes, and partial-`targets` fallback in `#applyCoalescedViewport`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 429 files): PASS (0 errors)
- `@arcward/render` Node (`src/water/`): 4/4 files, 25/25 tests PASS (`621 ms`)
- `@arcward/render` Chromium WebGPU (`src/water/pass.browser.test.ts`): 1/1 file, 3/3 tests PASS (`589 ms`, 0 WebGPU validation errors)
