# 2026-12-10 — Core `render/worker.ts` + Shared `wgsl/` Library Hardening

- **Agent / tool:** Antigravity (`bank-lip`, previous model)
- **Branch:** `antigravity/feat-render-worker-hardening`
- **Scope:** `packages/render/src/{worker.ts,worker.test.ts}` + `packages/render/src/wgsl/{depth.ts,octahedral.ts,cylinder.ts,compose.ts,wgsl.test.ts}`

## What changed

1. **Render worker hook, pass-wiring, fatal capture & scheduling hardening (`packages/render/src/worker.ts`):**
   - Added `ownHook()` (`!Array.isArray` + `Object.hasOwn` + `typeof === 'function'`) for `onInit`, `onRing`, and `onPasses` so `null`, array, or prototype-inherited hook properties never crash or hijack `startRenderWorker()`.
   - Guarded `wireTerrainGroundSamplers()` against non-array `passes` and throwing `setGroundSampler()` hooks; isolated `onPassesHook` inside `try/catch` + `safeObsError()`; checked `stopped || failed` after `onRingHook`.
   - Isolated `obs.error` calls in `safeObsError()`, guarded `m.flags` / `m.snapshots` / `ev?.data` / `captureFrame` `scale`/`maxDim`, wrapped `captureOneShot`/`probeShaderDebug` in `Promise.resolve(...)`, rejected early-queued `captureFrame` requests on fatal `init()`, and added `try/catch` + `.unref?.()` fallback around `scope.requestAnimationFrame()`.
2. **Shared WGSL library Metal-3 fast-math & TS mirror hardening (`packages/render/src/wgsl/**`):**
   - `depth.ts`: upgraded `linearDepthFromReversedZ` WGSL from `depth <= 1e-30` (fails open on `NaN`) to Metal-3 ordered `!(depth > 1e-30) || !(depth <= 1e30)`; bounded `unprojectReversedZ` (`[-1e12, 1e12]`) and `viewRayFromFragPos` (`len2 <= 1e30`); guarded `Infinity`/nullish matrix/non-finite outputs in TS mirrors.
   - `octahedral.ts`: added ordered finite L1 guard (`(l1 > 1e-12) && (l1 <= 1e30)`) + `[0, 1]` clamp in `octEncode` (WGSL + TS) and upper finite bound (`len2 <= 1e30`) in `octDecode` (WGSL + TS).
   - `cylinder.ts`: added Metal-3 ordered finite guards in `sincSafe`, `cylinderCamRelPos`, and `cylinderRotateNormal` (WGSL + TS) for `NaN`/non-finite `x` and `radiusM`.
   - `compose.ts`: skipped non-string entries safely and returned `''` when all parts are empty.
3. **Regression tests (`worker.test.ts`, `wgsl/wgsl.test.ts`):**
   - Added full coverage for worker hook/fatal/rAF/captureFrame guards and WGSL/TS mirror Metal-3 finite bounds (zero self-equality NaN checks).

## Verification

- `./node_modules/.bin/biome check packages/render/src/worker.ts packages/render/src/worker.test.ts packages/render/src/wgsl/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/worker.test.ts src/wgsl/wgsl.test.ts src/frame/passes.test.ts`): **3/3 files, 17/17 PASS (`1.11 s`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/wgsl/wgsl-compile.browser.test.ts`): **1/1 file, 1/1 PASS (`132 ms`, `951 ms` total, `0` GPU compilation/validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.15 s`)**
