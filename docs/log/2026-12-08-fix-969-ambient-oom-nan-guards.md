# Fix `render/ambient` `#ensureTargets` OOM/VRAM drift, `horizon`/`gtao` overflow-to-NaN, and copy/destroy cleanup (#969)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Date:** 2026-12-08
- **Issue:** #969
- **Branch:** `antigravity/fix-969-ambient-oom-nan-guards`

## What was fixed

Addressed all 4 findings in `#969` strictly inside `packages/render/src/ambient/**`:

1. **`packages/render/src/ambient/pass.ts` (`#ensureTargets` OOM rollback & VRAM tracking)**
   - Guarded `#fallbackAmbientTex` + `createView()` via local variable + `try/catch` destroying the texture on view failure so `#fallbackAmbientTex` never leaks with `#fallbackAmbientView === null`.
   - Delayed committing `#r8StageBuf` and `#r8StageBytesPerRow` until `device.createBuffer(...)` succeeds.
   - Wrapped target creation/teardown in `try/finally` that recomputes `this.stats.vramBytes` and emits `obs.count(memMetric('ambient'), delta)` from actual live GPU resources so partial OOM throws never leave VRAM stats permanently drifted.
2. **`packages/render/src/ambient/pass.ts` (`canCopyPack`, early exit, `destroy()`, `setConfig()`)**
   - Required `externalAmbientTex.width >= halfW && externalAmbientTex.height >= halfH` in `canCopyPack` so undersized external textures cleanly fall back to fullscreen blit instead of triggering WebGPU `copyBufferToTexture` validation errors.
   - Called `this.#resources?.clear()` on the missing-bindGroup early exit (`line 532`).
   - Cleared strong GPU handle references (`#blitAttachment.view`, `#copySrc.buffer`, `#copyDst.texture`) in `#destroyTargets()` (called by `destroy()` and resize/downgrade).
   - Skipped explicit `undefined` properties in `setConfig(partial)` so they never overwrite active config fields.
3. **`packages/render/src/ambient/horizon.ts` & `packages/render/src/ambient/horizon.wgsl`**
   - Short-circuited `maxSlope >= 1e8` (including `+Infinity` from opposing `±1e308` heights) to `sinAngle = 1` in `sampleHorizonOcclusionAt` so `maxSlope * maxSlope` never overflows to `Infinity` (`0` or `NaN` occlusion).
   - Clamped `maxSlope` to `[0.0, 1e4]` before squaring in `horizon.wgsl`.
4. **`packages/render/src/ambient/gtao.ts` (`temporalVarianceClamp`)**
   - Clamped finite AO neighbourhood samples to `[0, 1]` before accumulating `m1` and `m2` so huge finite inputs cannot overflow to `Infinity - Infinity = NaN`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint`: PASS
- `@arcward/render` Node (`src/ambient/`): PASS
- `@arcward/render` Chromium WebGPU (`src/ambient/pass.browser.test.ts`): PASS
