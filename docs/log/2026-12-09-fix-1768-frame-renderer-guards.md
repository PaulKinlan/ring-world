# 2026-12-09 — fix-1768-frame-renderer-guards

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1768` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-1768-frame-renderer-guards`

## Summary of Changes
1. **`packages/render/src/frame/renderer.ts`**
   - **`captureOneShot()` cleanup isolation:** Wrapped `buf.unmap()`, `buf.destroy()`, and `tempOut.destroy()` in independent `try/catch` blocks inside `finally` so a device-loss `unmap()` throw cannot leak the offscreen capture output/buffer or permanently wedge `this.#capturing = true`.
   - **`#teardown()` & `destroy()` cleanup isolation:** Captured and cleared `#timer`, `#uniformBuffer`, `#toneMap`, `#out`, and `#gpu` before invoking each `.destroy()` inside independent `try/catch` blocks so a secondary throw during device loss or shutdown never skips freeing downstream GPU resources.
   - **`frame()` `GpuTimer` abort on uncaught frame/submit errors:** Added `timerResolved` tracking so `timer.abort()` runs in `finally` whenever an exception occurs after `timer.begin(encoder)` (`targets.clear`, `out.current()`, `createView()`, `toneMap.encode()`, post-tonemap hooks, `timer.resolve()`), and wrapped `encoder.finish()` / `device.queue.submit()` to call `timer.abort()` on throw so `state === 1` timestamp readback ring slots never leak.
   - **`frame()` non-finite guards:** Sanitized `nowMs` (`safeNowMs`), `out.width`/`out.height`, and `jitter` (`Number.isFinite(...) ? ... : 0`) before writing `FrameUniforms`.
2. **`packages/render/src/frame/hifi-hooks.ts`**
   - **`resolveInternalSize()`:** Guarded `maxDim`, `outputWidth`, and `outputHeight` against non-finite or `<= 0` inputs so `out2` (`Int32Array`) always receives valid integer dimensions in `[1, safeMax]` instead of `0`.
3. **`packages/render/src/frame/renderer.test.ts`**
   - Added 4 regression tests verifying `resolveInternalSize()` edge cases, throwing-resource `destroy()` isolation, `captureOneShot()` `unmap()` throw recovery, and `frame()` `GpuTimer` abort + non-finite jitter/`nowMs` sanitization.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`450` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/`: **10/10 files, 60/60 tests PASS** (`729 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/frame/capture.browser.test.ts`: **2/2 files, 11/11 tests PASS** (`2.90 s`, `render CPU: 0.018 ms/frame`, `seam vs far: 0 of 9216 pixels differ`)
