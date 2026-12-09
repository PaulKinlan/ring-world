# Fix GPU OOM cleanup and non-finite origin guards in device, shader-debug, and debug passes (#896)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** #896
- **Branch:** `antigravity/fix-896-device-debug-oom`

## What changed

Audit of `packages/render/src/{device,debug,shader-debug}/**` identified four GPU resource-lifecycle and numeric-guard issues:

1. **`packages/render/src/device/gpu-timer.ts`**
   - Wrapped timestamp `GPUQuerySet` and resolve/readback `GPUBuffer` allocation in `GpuTimer`'s constructor inside `try / catch` calling `this.destroy()` before rethrowing so partial allocations (e.g. OOM on `#resolve` or readback ring slot `i > 0`) never leak `#querySet` or earlier buffers.
   - Made `destroy()` idempotent via an early `if (this.#destroyed) return;` guard, nulled `#querySet` and `#resolve`, and cleared `#writes`.
2. **`packages/render/src/shader-debug/probe.ts`**
   - Wrapped `ShaderDebugProbeSampler.#initGpuResources(device)` in `try / catch` calling `#releaseGpuResources()` before rethrowing and delayed assigning `this.#device = device` until all buffers and pipeline succeed, preventing buffer leaks and permanent wedging on partial allocation failure.
   - Guarded `#initGpuResources(device)` and `device.createBindGroup(...)` in `encode()` so allocation failures resolve `#pending` / `#queued` probes with `null` instead of leaving caller promises hanging or aborting the surrounding render frame, allowing subsequent probes to retry cleanly.
3. **`packages/render/src/shader-debug/pass.ts`**
   - Delayed committing `#device`, `#layout`, `#pipeline`, and `#paramsBuffer` in `ShaderDebugPass.init()` until `device.createBuffer(...)` succeeds, calling `#releaseGpuResources()` on throw so the pass never ends up half-initialized.
4. **`packages/render/src/debug/pass.ts`**
   - Delayed committing `#device`, `#layout`, `#pipeline`, and `#params` in `DebugGridPass.init()` until after `await createRenderPipelineAsync(...)` and `device.createBuffer(...)` succeed, rolling back via `this.destroy()` on OOM when the init token is still current.
   - Added non-finite / non-positive guards in `DebugGridPass.encode()` for `ctx.ring.circumferenceM` and `ctx.origin.{absS, u, h}` before writing uniforms or beginning a render pass, and normalized modulo wrapping for `toZero` (`(((C - absS) % C) + C) % C`) so out-of-range `absS` values wrap cleanly into `[-C/2, C/2]`.

## Real-GPU sanity check (Apple Metal 3)

Before filing `#896`, also verified the newly-merged Views 6–7 (`ref-under-the-plate`, `ref-into-the-ground`) and `waterfall` scenes on real Apple Metal 3 hardware (`Chrome 159.0.8154.6`, `pnpm bench --headless --duration 3 ref-under-the-plate ref-into-the-ground waterfall`, `0` errors):

| Scene | Tier | First frame | `render.frame` p50/p95 | Key GPU passes (p50/p95) |
| --- | --- | --- | --- | --- |
| `ref-under-the-plate` | high | 632 ms | 0.42 / 2.60 ms | `gpu.terrain 1.44/1.55 ms`, `gpu.atmosphere 0.84/0.93 ms`, `gpu.sky 0.77/0.84 ms`, `gpu.tonemap 0.88/0.96 ms` |
| `ref-into-the-ground` | high | 313 ms | 0.43 / 2.79 ms | `gpu.digging 0.00/0.00 ms`, `gpu.terrain 1.95/2.15 ms`, `gpu.atmosphere 1.05/1.25 ms`, `gpu.sky 0.97/1.11 ms` |
| `waterfall` | high | 769 ms | 0.28 / 1.63 ms | `gpu.waterfalls 0.47/0.98 ms` (`< 1.00 ms` hero budget), `gpu.water 0.25/0.68 ms`, `gpu.terrain 0.04/0.53 ms`, `gpu.sky 0.27/0.65 ms` |

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 331 files)
- `pnpm --filter @arcward/render exec vitest run --project node src/device/ src/debug/ src/shader-debug/`: 4/4 files, 23/23 tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/debug/pass.browser.test.ts src/shader-debug/pass.browser.test.ts src/device/vram.browser.test.ts`: 3/3 files, 5/5 tests PASS
