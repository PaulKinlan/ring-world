# 2026-12-16: Render Frame Renderer Split (`#6951`)

- **Task:** `#6951` (`Refs #5374`) — modularize `packages/render/src/frame/renderer.ts` (`1,866` LOC) into cohesive submodules and remove it from `tools/check/src/ratchets/god-files-allowlist.json`.

## Module Decomposition

Split `packages/render/src/frame/renderer.ts` into 6 strictly acyclic modules, every file under `470` LOC, while preserving all 7 named exports (`MAX_RECOVERIES`, `PASS_INIT_CONCURRENCY`, `isDeviceLossError`, `SnapshotSource`, `RendererOptions`, `RendererStats`, `Renderer`), every `Renderer` public member, zero steady-state frame allocations, `sharedColorPass` coalescing, and `GpuTimer` segment attribution:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/render/src/frame/renderer-capture.ts` | 130 | Transient offscreen `captureOneShot` readback pipeline and staging cleanup |
| `packages/render/src/frame/renderer.ts` | 342 | Slim `Renderer` public facade and re-exports |
| `packages/render/src/frame/renderer-device.ts` | 365 | WebGPU device setup, loss detection/recovery retry loop, and sync/async teardown |
| `packages/render/src/frame/renderer-shared.ts` | 383 | Shared constants, public interfaces, internal state container, gate guard, and recovery formatter |
| `packages/render/src/frame/renderer-passes.ts` | 454 | Lazy `PassSlot` discovery, concurrent two-stage init, ring reconciliation, and pass fault isolation |
| `packages/render/src/frame/renderer-frame.ts` | 469 | Zero-allocation steady-state `frame()` execution: snapshots, uniforms, coalesced encode, and submit |

- **Allowlist delta:** Removed `"packages/render/src/frame/renderer.ts": 1866` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,866` cap LOC).
- **Targeted tests:** `@arcward/render` `src/frame/` Node tests (`20/20` files, `149/149` tests including `renderer.test.ts` `27/27` and `passes-lazy.test.ts` `13/13`) pass.
