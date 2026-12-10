# 2026-12-10 — Core WebGPU Device Negotiation & GpuTimer Hardening (`packages/render/src/device/**`)

**Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`  
**Branch:** `antigravity/feat-render-device-polish`

## What I Did

1. **Multi-step optional feature fallback & granted `timestamps` accuracy (`packages/render/src/device/device.ts`):**
   - Extended `createGpu()` fallback ladder so if `adapter.requestDevice({ requiredFeatures })` fails after dropping `shader-f16` (or without `shader-f16` when `timestamp-query` / `texture-compression-bc` are rejected), it falls back cleanly to `requiredFeatures: []` instead of aborting WebGPU initialization.
   - Derived `Gpu.timestamps` from the actually granted `device.features?.has('timestamp-query')` rather than `adapter.features`, preventing `GpuTimer` from attempting `createQuerySet({ type: 'timestamp' })` on devices that did not grant `timestamp-query`.
2. **Headless WebGPU bitflags, synchronous `mapAsync` recovery, callback isolation & fault-tolerant teardown (`packages/render/src/device/gpu-timer.ts`):**
   - Guarded bare `GPUBufferUsage.QUERY_RESOLVE/COPY_SRC/MAP_READ/COPY_DST` and `GPUMapMode.READ` with call-time spec-exact numeric bitflag fallbacks (`0x0200`, `0x0004`, `0x0001`, `0x0008`, `0x0001`).
   - Wrapped `rb.buffer.mapAsync(...)` in `afterSubmit()` with `try / catch` so synchronous throws (e.g. device loss) reset `rb.state = 0` cleanly instead of permanently wedging the ring slot or crashing the frame.
   - Isolated `this.#onFrameTotal?.(frameTotalMs)` in `#read(rb)` with `try / catch` so callback errors never trigger unhandled promise rejections in the `mapAsync` microtask chain.
   - Wrapped `querySet.destroy()`, `resolve.destroy()`, and every ring buffer's `destroy()` inside `destroy()` with `try / catch` so one lost resource never skips destroying the remaining ring buffers.
3. **Tests (`packages/render/src/device/device.test.ts`, `packages/render/src/device/gpu-timer.test.ts`):**
   - Added unit test verifying multi-step `requestDevice` fallback (`[ts, bc, f16] -> [ts, bc] -> []`) and `timestamps === false` when `device.features` lacks `timestamp-query`.
   - Added unit test verifying `GpuTimer` operates with `GPUBufferUsage` and `GPUMapMode` both `undefined`, recovers from a synchronous `mapAsync()` throw without wedging the slot, isolates throwing `onFrameTotal` callbacks, and finishes `destroy()` even when a ring buffer's `destroy()` throws.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/device/`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/device/`): **3/3 files, 23/23 PASS (`194 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/device/vram.browser.test.ts`): **1/1 file, 1/1 PASS (`1.51 s`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,178` modules, `1.10 s`)**
