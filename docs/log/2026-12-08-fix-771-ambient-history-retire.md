# Fix #771: Bind fallback ambient group in prepass to prevent destroyed `ambient history` on resize/downgrade

**Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
**Issue:** #771 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-771-ambient-history-retire`

## Root Cause

`PrepassPass` (`PASS_ORDER.prepass = 150`) encodes depth, normal/roughness, and motion-vector draws for `TerrainPass.prepass`, `TreePass.prepass`, and `GroundCoverPass.prepass` into the frame's shared `CommandEncoder` **before** `AmbientPass.encode` (`PASS_ORDER.ambient = 160`) runs.

Even though `fsPrepass` in all three shaders only outputs G-buffer targets and never samples `ambientAt`, the prepass draw helpers bound `AmbientResources.bindGroup`, which points to the live GTAO `ambient history 0` / `ambient history 1` textures from the previous frame. Whenever `DynamicResolution` changed internal render scale (`sizeChanged`) or quality dropped to `'low'`/`laptop`, `AmbientPass.encode` immediately called `texture.destroy()` on `ambient history 0/1` later in the **same** command encoder, causing WebGPU `Queue.Submit` validation to reject the submission (`Destroyed texture [Texture "ambient history 0"] used in a submit`).

Keeping immediate target destruction in `AmbientPass.encode` (verified by `packages/render/src/ambient/gtao.test.ts`, which asserts `.destroyed === true` synchronously on downgrade to release VRAM immediately) meant the proper fix is to never bind transient history textures during `PASS_ORDER.prepass`.

## Changes

- `packages/render/src/ambient/resources.ts`: exposed `get fallbackBindGroup(): GPUBindGroup` returning the permanent neutral `1x1` `#fallbackBg` (destroyed only in `AmbientResources.destroy()`).
- `packages/render/src/groundcover/pass.ts`: bound `ambient.fallbackBindGroup` in `GroundCoverPass.prepass` (`#draw` lit path continues to bind `ambient.bindGroup`).
- `packages/render/src/terrain/pass.ts`: added `isPrepass = false` to `TerrainPass.#drawGeometry(...)`, passing `true` from `TerrainPass.prepass` so prepass binds `ambient.fallbackBindGroup` while `TerrainPass.encode` binds `ambient.bindGroup`.
- `packages/render/src/trees/pass.ts`: added `isPrepass = false` to `TreePass.#recordDraws(...)`, passing `true` from `TreePass.prepass` so both mesh and impostor prepasses bind `ambient.fallbackBindGroup` while `TreePass.encode` binds `ambient.bindGroup`.
- `packages/render/src/ambient/resources.test.ts`: added unit test confirming `fallbackBindGroup` stays unchanged across `setPacked()` / `clear()` transitions.
- `packages/render/src/ambient/wiring.browser.test.ts`: extended the WebGPU `PrepassPass + AmbientPass + TerrainPass + TreePass + GroundCoverPass` integration test with `r.resize(W + 32, H + 16, 1)`, `r.resize(W, H, 1)`, `r.setQuality('low')`, and `r.setQuality('high')` inside `device.pushErrorScope('validation')`.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/ src/terrain/ src/trees/ src/groundcover/`: 21 test files, 123 tests passed.
- `pnpm --filter @arcward/render exec tsc --noEmit`, Biome check on all edited files, and `node tools/check/src/cli.ts`: all passed.
- Headless Chromium (`chromium-isolated`, Apple Metal 3):
  - `src/ambient/wiring.browser.test.ts`: 3/3 passed (0 WebGPU validation errors across grow, shrink, laptop downgrade, upgrade, and `AmbientPass.destroy()`).
  - `src/ambient/pass.browser.test.ts`: 6/6 passed.
  - `src/terrain/pass.browser.test.ts`: 17/17 passed.
  - `src/groundcover/pass.browser.test.ts`: 6/6 passed.
  - `src/trees/pass.browser.test.ts`: 6/6 passed.
