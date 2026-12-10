# 2026-12-10 — Solar Corona Render Pass Polish (`?flags=solar-corona`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-solar-corona-polish`
**Scope:** `packages/render/src/solar-corona/{model.ts,solar-corona.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **Overflow-safe arc wrapping, finite `sunDir`/optional `star` guards & wrapped `animTimeS` (`model.ts`):**
   - Replaced raw `absS(view)` with overflow-safe `wrapSolarCoronaAbsS(view, circM)` (using `TILE_BASE_M`, exact even for `ts0 = 1e12`).
   - Sanitized `override.sunDir` and `scratch.light.sunDirLocal` components against non-finite values, optional-chained `ring.star?.colorRGB` and `ring.star?.angularRadiusRad`, and wrapped non-frozen `animTimeS` via `floorMod(safeTime, 3_600)` so `f32` trig stays sharp at large timestamps.

2. **Metal 3 `shader-f16` `-ffast-math`-safe hue-preserving HDR cap (`solar-corona.wgsl`):**
   - Added ordered-comparison `f32` `clampSolarCoronaHdr(rgb, hdrCap)` replacing raw `min(rawRgb, vec3(hdrCap))` (which leaked negative/`NaN` values and skewed ruby-rose chromosphere & golden diamond-ring hue) and sanitized `totality`, `diamondStrength`, and `starTint`.

3. **Pre-`writeBuffer` coalescing & `#layout` guards, `0`-byte `reducedMotion` upload deduplication, `f16 -> f32` compile fallback & `lastUsedF16` (`pass.ts`):**
   - Checked `#layout` up front and resolved `sharedColorPass` & `sharedPipe` BEFORE requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` and BEFORE calling `device.queue.writeBuffer`.
   - Added zero-allocation `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion` frames) and `lastUsedF16` telemetry (reset cleanly in `destroy()`).
   - Added automatic `shader-f16 -> f32` pipeline compile fallback in `init()` with error teardown and post-allocation token guard.

4. **Regression tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit tests covering extreme `ts0 = 1e12` / `timeS = 1e6` wrapping, missing `star` & non-finite `sunDir` guards, pre-`writeBuffer` non-callable `beginRenderPass` skip, coalescing without standalone views, `0`-byte steady-state `reducedMotion` upload skip, `f16 -> f32` compile fallback, and `clampSolarCoronaHdr` WGSL invariant.
   - Added real Apple Metal 3 Chromium WebGPU assertions verifying `lastUploadedBytes === 0` under steady-state `reducedMotion` and `lastUsedF16 === usedF16`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/solar-corona/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/solar-corona/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 8/8 PASS** (`packSolarCoronaUniformsInto normalised = 0.00363 ms/frame` vs `0.05 ms` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/solar-corona/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`257 ms`, `0` GPU validation errors; `1080p high warm encode: normalised=0.060 ms, f16=true, totality=0.87, diamond=1.00, software=false`; `lastUploadedBytes === 0` on steady-state `reducedMotion`; `lastUsedF16 === usedF16`)**
