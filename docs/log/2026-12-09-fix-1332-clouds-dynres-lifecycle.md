# 2026-12-09 — Fix CloudsPass TAA dynamic-resolution sizing, deferred target retirement, and view cleanup (#1332)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1332
- **Branch:** `antigravity/fix-1332-clouds-dynres-lifecycle`

## What changed
- `packages/render/src/clouds/pass.ts`:
  - Resolves `safeWidth` / `safeHeight` in `#prepareComputeStep()` from `ctx.targets?.internalWidth` / `ctx.targets?.internalHeight` (falling back to `ctx.width` / `ctx.height`) so quarter-res targets, `cu.sizes`, `depthTex` loads, `setViewport`, and `setScissorRect` stay strictly within internal target bounds under M1.5 TAA dynamic resolution.
  - Clamps `textureLoad(depthTex, ...)` coordinates against `max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0))` in both `CLOUD_MARCH_WGSL` and `CLOUD_COMPOSITE_WGSL`.
  - Guards `compPass.setViewport` / `compPass.setScissorRect` with `typeof ... === 'function'` checks, wraps standalone `beginRenderPass` in `try/finally`, and clears `#colorAttachment.view` unconditionally in `finally` and `destroy()`.
  - Adds a zero-alloc 2-slot deferred GPU retirement queue (`#retireTexPrev`/`#retireTexNow`, `#retireBufPrev`/`#retireBufNow`) for `#destroyTargets(true)` on live TAA dynamic-resolution scale changes and inactive transitions, flushed once per frame in `#prepareComputeStep()` and drained immediately in `destroy()`.
- `packages/render/src/clouds/lifecycle.test.ts`:
  - Added Node unit tests covering WGSL `depthTex` clamping, `2×` TAA dynamic-resolution (`128×72` internal vs `256×144` output) target/viewport/scissor sizing, 2-frame deferred GPU retirement + immediate `destroy()` drain, and standalone `#colorAttachment.view` release on throw.
- `packages/render/src/clouds/pass.browser.test.ts`:
  - Added live Chromium WebGPU `2×` TAA dynamic-resolution test rendering into coalesced `sharedColorPass` (`128×72` -> `160×90` internal under `256×144` output) with `0` WebGPU validation errors.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`386` files, `0` issues): PASS
- `@arcward/render` Node (`src/clouds/`): **4/4 files, 34/34 tests PASS** (`783 ms`)
- `@arcward/render` Chromium WebGPU (`src/clouds/pass.browser.test.ts`): **1/1 file, 4/4 tests PASS** (`894 ms`, `shadowRelErr=0.17%`, `encodeMs=0.075`, `2×` TAA dynres `128×72 -> 160×90` internal under `256×144` output -> `0` WebGPU validation errors)
