# 2026-12-09 — Fix `#1913`: Harden `packages/render/src/device` (`vram.ts` & `device.ts`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `@waterfalls`)
- **Issue:** `#1913`
- **Branch:** `antigravity/fix-1913-render-device-vram-guards`

## What changed

1. **`packages/render/src/device/vram.ts`**
   - Guarded `UNCOMPRESSED_BYTES`, `ASTC_BLOCKS`, `SUBSYSTEM_INDEX`, and `QUALITY_LEVEL_OF` lookups with `Object.hasOwn()` plus `typeof === 'string'` checks (`formatBlockLayout('astc-toString-unorm')` previously resolved `Object.prototype.toString`, causing `estimateTextureBytes()` to compute `NaN` -> `0`).
   - Replaced 32-bit truncating `base >>> level` in `mipExtent()` for `base > 0xffffffff` with exact `Math.floor(base / 2 ** level)` while preserving the fast path for `<= 0xffffffff`; guarded null/non-object descriptors in `estimateTextureBytes()`/`estimateBufferBytes()` and `Number.isFinite()` overflow in `estimateBufferBytes()`.
   - Rebased `#recoverySinceMs` in `VramGovernor.evaluate()` and `#lastReportMs` in `VramTracker.maybeReport()` on backward clock jumps (`nowMs < ...`) so non-monotonic clocks cannot permanently stall VRAM pressure recovery or telemetry reporting; sanitized non-finite/negative `tracker.totalBytes`.
   - Isolated `maybeReport()` / accounting errors inside `VramTracker`'s `createTexture`/`createBuffer` wrappers and wrapped `origDestroy.call(this)` in `finally` inside both device and resource `.destroy()` wrappers so telemetry failures can never hide a created GPU resource or skip `origDestroy()`; rolled back partial `Object.defineProperty` installs cleanly on frozen devices.
2. **`packages/render/src/device/device.ts`**
   - Added explicit `!device` -> `NoWebGpuError` check, optional-chaining on `adapter.features`, `adapter.info`, `device.limits`, and `device.features` (preventing `TypeError` on WebGPU runtimes/mocks missing `adapter.info`), and `try/catch` teardown of `device` if post-`requestDevice` setup throws.
3. **`packages/render/src/device/{vram.test.ts,device.test.ts}`**
   - Added regression tests covering prototype-key format/subsystem/quality lookups, `> 2^32` mip extents, null/overflow descriptors, backward clock jumps on `VramTracker` and `VramGovernor`, throwing clock isolation across `createTexture`/`createBuffer`/`destroy`, missing `adapter.info`, and null `requestDevice()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/render` `tsc --noEmit` & `biome check src/device/`: PASS (`0` issues)
- `@arcward/render` Node Vitest (`src/device/vram.test.ts`, `src/device/device.test.ts`): PASS
- `@arcward/render` Chromium WebGPU Vitest (`src/device/vram.browser.test.ts`): PASS
