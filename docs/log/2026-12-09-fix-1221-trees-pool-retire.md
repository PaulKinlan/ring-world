# 2026-12-09 — `trees`: 2-slot deferred `#packedPoolBuffer` retirement on live quality toggle (`#1221`)

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1221-trees-pool-retire`
**Issue:** `#1221`

## Root Cause
When toggling quality live (`High -> Low -> High`) in the Performance HUD, `CascadeShadowPart` (order `100`) invokes `TreeShadowCaster` and binds `TreePass.#packedPoolBuffer` (`trees plant pool (192)` / `(512)`) into the current frame's `GPUCommandEncoder`. Later in the same frame, `TreePass.#prepareCull()` sees `ctx.quality !== this.#quality` and calls `#createPackedPoolBuffer()`, which previously called `this.#packedPoolBuffer?.destroy()` synchronously — triggering a WebGPU `GPUValidationError` (`[Buffer "trees plant pool (192)"] used in submit while destroyed.`) at `Queue.Submit`.

## Fix
- **`packages/render/src/trees/pass.ts`:** Replaced synchronous `this.#packedPoolBuffer?.destroy()` in `#createPackedPoolBuffer()` with a 2-slot deferred retirement queue (`#retirePoolPrev` / `#retirePoolNow`, matching `ContactShadowPass` `#1190` and `CloudShadowMap`), advanced once per frame via `#flushRetiredPool()` at the start of `#prepareCull()` and flushed immediately in `TreePass.destroy()` (zero VRAM leaks).
- **`packages/render/src/trees/lifecycle.test.ts`:** Added Node unit test verifying deferred reclamation after 2 steady frames across rapid `high -> low -> high` toggles and immediate reclamation on `destroy()`.
- **`packages/render/src/trees/pass.browser.test.ts`:** Added live WebGPU same-encoder regression test running `ShadowsPass` (`TreeShadowCaster`) + `TreePass` across 4 consecutive `low`/`high` toggles with `0` validation errors.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`378` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest (`src/trees/`): **3/3 files, 18/18 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/trees/pass.browser.test.ts`): **1/1 file, 8/8 tests PASS** (`warm encode CPU max=0.145 ms`, `0` WebGPU validation errors)
