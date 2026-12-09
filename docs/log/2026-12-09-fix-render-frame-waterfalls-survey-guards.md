# 2026-12-09 — Defensive guards for render `{frame,waterfalls,survey-lens}/`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-render-frame-waterfalls-survey-guards`
- **Issue / Refs:** `Refs #1644` (board `#5269`)

## What changed

1. **`packages/render/src/frame/{camera,coalesce,hifi-hooks,hifi-targets,output,renderer,uniforms,view}.ts`**
   - **`renderer.ts`**: guarded `setRing` against destroyed/non-object specs, `setQuality` against prototype/invalid keys (with `Object.hasOwn(QUALITY_LEVEL_OF, ...)` fallback in `frame()`), `setArtDials` & constructor `artDials` against non-array inputs, `setCraftState` against malformed/array payloads, and `addPostToneMapHook` against non-function arguments while keeping `PostToneMapHook` throw-and-abort recovery semantics intact.
   - **`output.ts` & `coalesce.ts`**: made `CanvasOutput.destroy()` and `TextureOutput.destroy()` idempotent via `#destroyed` tracking and wrapped `ColorPassCoalescer.flush()` `p.end()` in `try/catch`.
   - **`hifi-targets.ts` & `hifi-hooks.ts`**: protected `spec.scale[quality]` and `QUALITY_TIERS[quality]` lookups with `Object.hasOwn`, and guarded `sortPassesInOrder` / `resolveInternalSize` output length bounds.
   - **`camera.ts`, `view.ts`, `uniforms.ts`**: added bounds/object checks on output matrices/vectors (`viewProjection`, `invert`, `transform`, `applyJitter`, `buildPrevViewProj`, `interpolateView`, `updateOrigin`, `FrameUniformWriter.write`) without altering any finite camera/uniform math or allocating per frame.
2. **`packages/render/src/waterfalls/{cull,features,mist,pass,ribbon,wasm}.ts`**
   - **`pass.ts`**: added `#destroyed` gating (`encode` skips after `destroy()`), `safeDestroyBuffer` wrapping around all 10 GPU buffer `.destroy()` calls so one failure never skips subsequent releases, `Object.hasOwn(QUALITY_LEVEL_OF, ...)` protection, nullish `FrameContext` checks, and `setFeatures`/`upsertProvinceFeatures`/`setLook`/`setRing` guards.
   - **`cull.ts`, `features.ts`, `mist.ts`, `ribbon.ts`, `wasm.ts`**: added nullish/non-object/non-array/non-finite guards across `maxWaterfallDistanceM`, `evaluateWaterfallVisibility`, `cullWaterfallsInto`, `cameraStateFromAbsS`, `networkFeaturesToWaterfalls`, `createRapidsBoostAt`, `buildWaterfallPreset`, `computeMistVolumeBounds`, `fillMistBillboardsIntoTs`, `fillMistVolumesInto`, `tryFillMistBillboardsWasm` (with `try/catch` and batch-count clamping), `evaluateRibbonProfile`, and `evaluateRibbonSurface`.
3. **`packages/render/src/survey-lens/{pass,types}.ts`**
   - Guarded `getSurveyLensProfile` against prototype/invalid mode keys (`Object.hasOwn`), hardened `packSurveyLensUniformsInto` against undersized/invalid `out32`, malformed `ring`/`view`, and non-array/invalid `ruinMarkers` entries, and guarded `SurveyLensPass.setRing` / `SurveyLensPass.encode` against nullish `FrameContext` fields.
4. **Tests (`0` raw `performance.now()`)**
   - Added Node Vitest coverage in `frame/renderer.test.ts`, `waterfalls/pass.test.ts`, and `survey-lens/pass.test.ts`.

## Verification

- `pnpm biome check --write packages/render/src/frame packages/render/src/waterfalls packages/render/src/survey-lens` -> `Checked 57 files`, 0 errors.
- `pnpm --filter @arcward/render lint` (`biome check .`) -> `Checked 542 files`, 0 issues.
- `pnpm --filter @arcward/render typecheck` (`tsc --noEmit -p tsconfig.json`) -> PASS.
- `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/render exec vitest run --project node` -> `150 passed (150)` files, `967 passed (967)` tests in `5.67s`.
