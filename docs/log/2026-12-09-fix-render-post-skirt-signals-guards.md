# 2026-12-09 — Render post, sky-living-artefact, horizon-skirt & surfaces guards

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/fix-render-post-skirt-signals-guards`
- **Scope:** `packages/render/src/{post/{bloom.ts,exposure.ts,tonemap.wgsl,tonemap.ts,pass.ts,{bloom,exposure,tonemap,pass}.test.ts},sky-living-artefact/{schedule.ts,pass.ts,{schedule,lifecycle}.test.ts},horizon-skirt/{geometry.ts,pass.ts,{geometry,pass}.test.ts},surfaces/{pass.ts,pass.test.ts}}` (strictly leaving `sky-living-artefact/workbench.{ts,test.ts}` untouched).

## Changes

1. **`packages/render/src/post/`**
   - `tonemap.wgsl`: clamped `exp2(params.exposureBloom.z + frameComp)` exponent to `[-20.0, 20.0]` and exposure to `[0.0, 65504.0]` so extreme `frame.exposure.z` never overflows to `Infinity`/`NaN`; guarded `textureDimensions(sceneTex, 0) > 0` before `textureLoad`.
   - `exposure.ts`: ordered `loExp = min(params.limits.y, params.limits.z)` and `hiExp = max(...)` in `EXPOSURE_REDUCE_WGSL` so WGSL `clamp()` never hits inverted-bounds UB; made `histogramStrideForQuality()` prototype-safe via `Object.hasOwn(QUALITY_LEVEL_OF, quality)`; added nullish guards across `exposureRangeForRing()`, `isInsideStarDisc()`, `buildLuminanceHistogram()`, `computeHistogramTarget()`, and `ExposureStage.prepare()`; isolated buffer `.destroy()` calls in `ExposureStage` constructor catch and `destroy()`.
   - `bloom.ts`: added nullish/non-finite guards in `simulateUniformBloomEnergy()` and `karisDownsampleCpu()`; isolated every GPU texture/buffer `.destroy()` via `safeDestroy()` across `BloomPyramid` constructor catch, `ensure()` catch, `#destroySlotList()`, and `destroy()`.
   - `tonemap.ts`: made `applyGradePreset()` prototype-safe via `Object.hasOwn(GRADE_PRESETS, id)` with fallback to `arcward-default` and nullish `dials`; added nullish guards across `computeStarWhiteBalance()`, `acesFitted()`, `evaluateTonemapCpu()`, and `packTonemapParams()`; isolated `paramsBuffer.destroy()` and nested `try { pass?.end(); } finally { clear #attachment.view }` in `PostToneMapStage.encode()`.
   - `pass.ts`: whitelisted keys via `Object.hasOwn(DEFAULT_POST_DIALS, k)` in `setDials()` and `Object.hasOwn(DEFAULT_EXPOSURE_CONFIG, k)` in `setExposureConfig()`; made `QUALITY_LEVEL_OF` lookup prototype-safe in `encodePost()`; added nullish guards in `setRing()`, `runPostToneMapHooks()`, and `opts.outputTexture`; cleared all stage/transient references before isolated `safeDestroy()` in `destroy()`.
2. **`packages/render/src/sky-living-artefact/`**
   - `schedule.ts`: guarded `seedToU32()` against non-bigint/non-number inputs; guarded nullish `ring`, `pools`, `ring.light`, `plates`, `artificial`, `star`, and `atmosphere`/`tintRGB`; verified finite `camSNorm` and isolated `lightAtInto()` calls.
   - `pass.ts`: guarded nullish `ctx`/`ctx.view` in `encode()` and isolated `paramsBuffer.destroy()` in `init()` catch and `destroy()` after clearing references.
3. **`packages/render/src/horizon-skirt/` & `packages/render/src/surfaces/`**
   - `horizon-skirt/geometry.ts`: guarded nullish `ring`, `camPos`, `ring.atmosphere`/`tintRGB`, clamped negative tint RGB to `>= 0`, and verified `camSNorm` in `[0, 1)`.
   - `horizon-skirt/pass.ts`: guarded nullish `data` and `device.limits?.maxTextureDimension2D` in `uploadOverview()` and nullish `ctx`/`ctx.view` in `preparePrepass()`, `prepass()`, `#prepareFrame()`, and `encode()`.
   - `surfaces/pass.ts`: guarded nullish `ctx` and isolated throwing `setSurfacesEnabled(false)` while clearing `#bound = null` in both `encode()` and `destroy()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check src/post src/sky-living-artefact src/horizon-skirt src/surfaces`: PASS (22 files, 0 issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/post/ src/sky-living-artefact/ src/horizon-skirt/ src/surfaces/`: PASS (9/9 files, 74/74 tests, 311 ms)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts src/sky-living-artefact/pass.browser.test.ts src/horizon-skirt/pass.browser.test.ts`: PASS (3/3 files, 10/10 tests, 1.83 s; `horizon-skirt encodeMs = 0.006 ms`)
