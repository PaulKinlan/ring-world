# 2026-12-09 — Defer AmbientPass GPU target retirement and guard compute/render passes (#1240)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1240`
- **Branch:** `antigravity/fix-1240-ambient-retire`

## Root Cause
During a WebGPU mid-encoder GPU lifetime audit of `packages/render/src/ambient/pass.ts` (matching the `#1190` `ContactShadowPass` and `#1221` `TreePass` synchronous `.destroy()` bug class):
1. `AmbientPass` (`PASS_ORDER.ambient = 160`) publishes `this.#historyViews[curr]` into `AmbientResources.setPacked(...)`. On dynamic-resolution resize, `high -> low` quality downgrade (`!QUALITY_TIERS[tier].gtao`), or fallback/stage target toggles, `AmbientPass` called `.destroy()` synchronously inside `encode()` before `device.queue.submit(...)`, risking `GPUValidationError: Destroyed texture used in a submit` whenever an earlier pass in the same `GPUCommandEncoder` bound `AmbientResources.bindGroup`.
2. Neither `beginComputePass` nor `beginRenderPass` was wrapped in `try/finally`, and `#blitAttachment.view`, `#copySrc.buffer`, and `#copyDst.texture` retained references to `ctx.targets` across frames after `encode()` returned.

## Changes
- `packages/render/src/ambient/pass.ts`:
  - Added a zero-allocation 2-slot deferred GPU retirement queue (`#retireTexPrev`/`#retireTexNow` and `#retireBufPrev`/`#retireBufNow`), flushed at the start of every `encode()` and immediately drained in `destroy()` (zero VRAM leaks).
  - Replaced synchronous `#destroyTargets()` calls during `encode()` (resize, `high -> low` downgrade, and fallback/stage toggles) with deferred `#releaseTargets(true)` retirement while keeping newly allocated partial OOM textures synchronously destroyed in `catch` and reverting `AmbientResources` to fallback cleanly.
  - Wrapped `beginComputePass`, `copyBufferToTexture`, and `beginRenderPass` in `try/finally`, unconditionally closing passes and clearing `#blitAttachment.view`, `#copySrc.buffer`, and `#copyDst.texture` on exit.
- `packages/render/src/ambient/gtao.test.ts`:
  - Updated downgrade & OOM tests to assert deferred 2-frame retirement and immediate cleanup on `destroy()`, and added regression coverage for deferred resize retirement and `try/finally` pass cleanup on dispatch/draw throw.
- `packages/render/src/ambient/wiring.browser.test.ts`:
  - Added a live Chromium WebGPU regression test binding `AmbientResources.bindGroup` in a pre-order compute pass *before* `AmbientPass.encode(...)` on the same `GPUCommandEncoder` across resize (`128×72 -> 96×54`) and `high -> low` downgrade (`0` validation errors).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint`: PASS
- `@arcward/render` Node `src/ambient/`: PASS
- `@arcward/render` Chromium WebGPU `src/ambient/pass.browser.test.ts` + `src/ambient/wiring.browser.test.ts`: PASS (`0` WebGPU validation errors)
