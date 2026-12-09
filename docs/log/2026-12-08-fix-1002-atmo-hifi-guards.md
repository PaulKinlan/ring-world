# 2026-12-08 — Fix `atmosphere-hifi` encode guards, LUT NaN key latch, uniform sanitization, and try/finally pass cleanup (#1002)

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]`
- **Issue:** `#1002` (`found, bug, size-S`), discovered while auditing `packages/render/src/atmosphere-hifi/` (`hifi-sky/` is an 8-line wrapper and `resolve/` was claimed in `#1000`).
- **Branch:** `antigravity/fix-1002-atmo-hifi-guards` (from `origin/main@835e308`)

## Root Cause & Fix

1. **`packages/render/src/atmosphere-hifi/pass.ts` (`AtmosphereHifiPass`):**
   - Guarded `encode()` against missing/invalid `ctx.ring` (`radiusM > 0`, `widthM > 0`, `circumferenceM > 0`, all finite) and non-finite `timeS` / `ctx.view.{ts0,s,u,h}` before creating bind groups, allocating froxel textures, or writing GPU uniforms.
   - Fixed the permanent `#lastSkyViewKey` / `#lastSkyLightKey` `NaN`-latch bug: keys are only written after successful finite checks and compute dispatch (`#lutDirty`/`#skyViewDirty`/`#skyLightDirty` reset after dispatch), and key comparison treats non-finite cached slots (`!Number.isFinite(...)`) as dirty.
   - Wrapped all four `beginComputePass` blocks (`static luts`, `skyview`, `skylight`, `froxel`) in `try/finally { cp.end(); }`.
2. **`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts` (`HifiSkyPass`):**
   - Added missing `!ring` and `!Number.isFinite(ring.radiusM) || !(ring.radiusM > 0)` guards alongside `widthM`/`circumferenceM`, normalized `timeS = ctx.timeS ?? ctx.view.timeS`, guarded `#uniformData[15]` (`inertialAngleRad`) finiteness before `Math.cos`/`Math.sin`, and wrapped `beginRenderPass` `pass.end()` + `#colorAttachment.view`/`#depthAttachment.view` clearing in `try/finally`.
3. **`packages/render/src/atmosphere-hifi/apply-pass.ts` (`HifiAtmosphereApplyPass`):**
   - Added `!ring`, finite positive `ring.{radiusM,widthM,circumferenceM}`, and `ctx.width >= 1` / `ctx.height >= 1` finite viewport guards with `fbW = Math.floor(ctx.width); fbH = Math.floor(ctx.height)` so `shared.encoder.setViewport`/`setScissorRect` never receive `0`, fractional `< 1`, or `NaN` dimensions (while keeping `view.h = NaN` fallback to the general pipeline tested in `lifecycle.test.ts`).
   - Wrapped standalone `beginRenderPass` `pass.end()` and `#color.view` clearing in `try/finally`.
4. **`packages/render/src/atmosphere-hifi/model.ts` & `uniforms.ts` (`clamp`, `hifiAtmosParams`, `packHifiAtmosUniforms`):**
   - Made `clamp` NaN-safe (`Number.isNaN(x) -> lo`), sanitized non-finite atmospheric dials/parameters via `finiteNonNeg` (preserving valid `0` values like `archBrightness: 0`), and guarded `Math.hypot` finiteness and `sunVisible` finiteness in `packHifiAtmosUniforms`.

## Verification

- TDD red (`vitest --project node src/atmosphere-hifi/lifecycle.test.ts`): failed `expected 3 to be +0` before `encode()` guard fix.
- `pnpm --filter @arcward/render exec vitest run --project node` (post-fix): `90/90` files, `575/575` tests PASS (`2.84 s`, `atmosphere-hifi/`: `4/4` files, `18/18` tests).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/ src/frame/renderer.browser.test.ts src/frame/hifi.browser.test.ts`: `3/3` files, `21/21` tests PASS (`2.79 s`, `0.02%` golden diff on `atmo-hifi-seam-128x72.json`).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm turbo run typecheck lint --affected`: PASS (`0` Biome errors/warnings).
- `pnpm --filter @arcward/web build`: PASS (`✓ built in 335ms`).
