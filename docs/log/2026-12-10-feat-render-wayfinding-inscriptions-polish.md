# 2026-12-10 — Wayfinding & Inscriptions Render Polish (`signal-cairns`, `survey-lens`, `inscriptions`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-wayfinding-inscriptions-polish`
- **Scope (`13` files):**
  - `packages/render/src/signal-cairns/{cairns.wgsl,types.ts,pass.ts,pass.test.ts}`
  - `packages/render/src/survey-lens/{lens.wgsl,types.ts,pass.ts,pass.test.ts}`
  - `packages/render/src/inscriptions/{inscriptions.wgsl,types.ts,batch.ts,pass.ts,inscriptions.test.ts}`
  - `docs/log/2026-12-10-feat-render-wayfinding-inscriptions-polish.md`

## What Changed

1. **`packages/render/src/signal-cairns/`:**
   - Replaced bare WebGPU globals (`GPUShaderStage`, `GPUBufferUsage`) with numeric WebGPU spec bitflags so headless Node tests run with zero DOM stubs.
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback and post-`createBuffer` abort guard in `SignalCairnsPass.init()`.
   - Exported overflow-safe `wrapSignalCairnAbsS(pos, circ)`, `safeSignalCairnDeltaS(from, to, circ)` (`TILE_BASE_M`, finite at `ts0 = 5 * 2 ** 1018`), and `signalCairnOneillBandPairCount(ring)` (trimmed lowercase defaulted `'oneill-banded-v1' -> 3`, preserving explicit finite `bands: 0`) wired into `isSignalCairnInOneillWindow` and `packSignalCairnsInto`.
   - Upgraded both `applySharedColorViewport` calls to 5-arg `(enc, targetW, targetH, ctx.width, ctx.height)`; wrapped animation phase via `floorMod(rawTimeS, 3600)` (frozen at `0` under `reducedMotion`, while passing unwrapped `rawTimeS` to `lightAtInto` for accurate ring day-cycle lighting); added bit-exact `Uint32Array` `#paramsBuffer` upload dedup (`lastUploadedBytes === 0` steady state).
   - Hardened `cairns.wgsl` with Metal-3 fast-math-safe ordered finite `safeNorm3`, `clampCairnHdr`, `cairnSafeF16Vec3`, `cairnSafeF16Scalar`, offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` VS culls, and ordered `rawDistM`/`distFade`/`centerClip.w`/`r2` guards.

2. **`packages/render/src/survey-lens/`:**
   - Replaced bare `GPUShaderStage` / `GPUBufferUsage` globals with numeric WebGPU spec bitflags.
   - Exported overflow-safe `wrapSurveyLensAbsS(pos, circ)` & `safeSurveyLensDeltaS(from, to, circ)` wired into `packSurveyLensUniformsInto`; normalized `-0 -> 0` in `clampFinite` and `scanPhase` via `floorMod(rawTimeS * 0.25, 1)`; guarded `Array.isArray(markers)` and non-object/array `setLensState`.
   - Added bit-exact `Uint32Array` `#paramsBuffer` upload dedup (`stats.lastUploadedBytes` `128 -> 0` steady state, reset on `#releaseResources()` / `encode()` / `destroy()`).
   - Hardened `lens.wgsl` with Metal-3 ordered finite hue-preserving `clampSurveyLensHdr` (`SL_HDR_CAP = 2.4`), ordered `dX`/`dY`/`nLen2`/`depthC`/`rawDistSq`/`dSq` guards, and finite alpha clamp.

3. **`packages/render/src/inscriptions/`:**
   - Replaced bare `GPUShaderStage`, `GPUBufferUsage`, and `GPUTextureUsage` globals with numeric WebGPU spec bitflags.
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback (`usingF16` recovery) in `InscriptionPass.init()`.
   - Exported overflow-safe `wrapInscriptionAbsS(pos, circ)`, `safeInscriptionDeltaS(from, to, circ)`, and `inscriptionOneillBandPairCount(ring)` (trimmed lowercase defaulted `'oneill-banded-v1' -> 3`, preserving explicit finite `bands: 0`) wired into `isInscriptionInOneillWindow`, `packVisibleInscriptionsInto`, `generateProceduralInscriptions`, and `pass.ts` `lightAtInto`.
   - Guarded `typeof ctx.encoder.beginRenderPass !== 'function'` strictly before packing / atlas upload / `writeBuffer`; added bit-exact `Uint32Array` upload dedup on both `#decalBuffer` and `#paramsBuffer` (`stats.lastUploadedBytes === 0` steady state); wrapped pulse phase via `floorMod(rawTimeS, 3600)` while keeping unwrapped `rawTimeS` for `lightAtInto` day-cycle lighting.
   - Hardened `inscriptions.wgsl` with Metal-3 ordered finite `insSafeF16`, `insSafeF16Vec3`, hue-preserving `clampInscriptionsHdr` (`INSC_HDR_CAP / max(peak, 1e-6)`), ordered VS `clipPos` cull, and ordered `depth`/`camDistSq`/`chiselLen2`/`sunLen2`/`halfLen2` guards.

## Verification

- `./node_modules/.bin/biome check packages/render/src/signal-cairns/ packages/render/src/survey-lens/ packages/render/src/inscriptions/`: **24 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/signal-cairns/ src/survey-lens/ src/inscriptions/ src/frame/passes.test.ts`): **8/8 files, 44/44 PASS**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/signal-cairns/pass.browser.test.ts src/survey-lens/pass.browser.test.ts src/inscriptions/pass.browser.test.ts`): **3/3 files, 6/6 PASS (`f16=true`, `software=false`, `0` GPU validation errors)**
- `pnpm --filter @arcward/web build`: **PASS**
