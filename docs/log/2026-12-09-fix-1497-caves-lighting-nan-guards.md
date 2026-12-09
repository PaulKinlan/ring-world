# 2026-12-09 — `fix-1497-caves-lighting-nan-guards` (`CavesLightingPass` WGSL NaN/div-by-zero guards & partial-targets fallback)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1497  
**Branch:** `antigravity/fix-1497-caves-lighting-nan-guards`

## What changed

1. **WGSL NaN and division-by-zero guards (`packages/render/src/caves-lighting/caves-lighting.wgsl`):**
   - Guarded `unprojectPixel()` division by `clip.w` via `abs(clip.w) > 1e-6`.
   - Added `safeNormalize(v, fallback)` (`len2 > 1e-8`) and replaced unguarded `normalize(-pC)` in `reconstructSurfaceNormal()` and unguarded `normalize(vec3(shOrig.x - pC.x, shOrig.y - pC.y, topH - pC.z))` at shaft mouths so zero-length vectors never poison additive HDR output or bloom.
   - Clamped `decayM = max(shMeta.y, 1e-3)` in WGSL before dividing.
2. **Partial-`targets` nullish fallback (`packages/render/src/caves-lighting/pass.ts`):** Switched `targets ? targets.internalWidth : ctx.width` to `targets?.internalWidth ?? ctx.width` (and height) so callers passing partial `targets` objects still apply valid coalesced viewport/scissor bounds.
3. **Regression tests (`packages/render/src/caves-lighting/caves-lighting.test.ts`):** Asserted all four WGSL guards and partial-`targets` viewport fallback.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`428` files, `0` issues)
- Node `packages/render/src/caves-lighting/caves-lighting.test.ts`: **1/1 file, 5/5 tests PASS** (`6 ms`)
- Chromium WebGPU `packages/render/src/caves-lighting/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`415 ms`, warm encode `0.145 ms`)
