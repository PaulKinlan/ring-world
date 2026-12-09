# 2026-12-09 — Coalesce ModelPass into sharedColorPass with internal TAA dynres viewport, defer instanceBuffer retirement, and harden init/encode lifecycle (#1432)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1432
- **Branch:** `antigravity/fix-1432-models-pass-coalesce-lifecycle`

## What changed
- `packages/render/src/models/pass.ts`:
  - Coalesces `ModelPass.encode()` directly into `ctx.sharedColorPass` when `useEqual && shared?.hasDepth`, resetting `setViewport`/`setScissorRect` from `ctx.targets?.internalWidth ?? ctx.width` and `ctx.targets?.internalHeight ?? ctx.height` (guarded by `Number.isFinite` + `>= 1` + function checks) to avoid splitting the M1.5 opaque-to-sky TBDR render pass.
  - Wraps standalone `beginRenderPass` in `try/finally` calling `pass?.end()` and unconditionally clearing `#color.view`, `#depth.view`, and `#depthReadOnly.view`.
  - Adds a zero-alloc 2-slot deferred GPU buffer retirement queue (`#retireBufPrev`/`#retireBufNow`, flushed once per `#prepare()`, drained immediately in `destroy()`) for `#instanceBuffer` capacity growth.
  - Adds `#initGen` stale-init fencing so overlapping same-device `init()` calls cannot overwrite newer pipelines or double-register `#caster`, plus `try/catch` rollback in `init()` and `#upload()`.
- `packages/render/src/models/pass.test.ts`:
  - Added pure-Node unit tests covering coalesced `sharedColorPass` + `2×` TAA dynamic-resolution viewport/scissor, standalone `try/finally` view cleanup on throw, 2-frame deferred `#instanceBuffer` retirement + immediate `destroy()` drain, and overlapping same-device `init()` fencing / pipeline-rejection cleanup.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`415` files, `0` issues): PASS
- `@arcward/render` Node (`src/models/`): **5/5 files, 38/38 tests PASS** (`431 ms`)
- `@arcward/render` Chromium WebGPU (`src/models/pass.browser.test.ts`): **1/1 file, 8/8 tests PASS** (`658 ms`, `4096 instances prepare median 0.240 ms`)
