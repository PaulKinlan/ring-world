# 2026-12-09 — Fix `packages/render/src/resolve/pass.ts` TAA reset commit, sync pipeline fallback, and lost-device `destroy()` (`#1744`)

- **Author:** `[antigravity gemini-4-neon]` (contracts)
- **Issue:** `#1744`

## Changes
- `packages/render/src/resolve/pass.ts`:
  - Deferred `this.#wasTaa = taa` and `this.#reset = false` until *after* bind-group creation and pass encoding succeed (using `const needReset = taa && (this.#reset || !this.#wasTaa)`), so a transient throw during bind-group creation or `beginRenderPass`/`beginComputePass`/`draw`/`dispatchWorkgroups` never drops a pending camera-cut / teleport / plain-upscale-to-TAA history reset.
  - Added synchronous `device.createRenderPipeline` / `device.createComputePipeline` fallbacks in `init()` when `*Async` methods are absent.
  - Isolated `this.#paramsBuffer?.destroy()` and `this.#blank?.destroy()` in independent `try/catch` blocks inside `destroy()` so a lost-device throw never skips destroying `#blank` or clearing cached GPU state.
- `packages/render/src/resolve/pass.test.ts`:
  - Added regression test covering preserved TAA resets across `encode()` throws (initial reset and plain-upscale -> TAA transition), sync render/compute pipeline fallbacks, and lost-device `destroy()` isolation.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit`: PASS
- `@arcward/render` `biome check src/resolve/`: PASS (`13` files, `0` issues)
- Node `packages/render/src/resolve/`: **4/4 files, 51/51 tests PASS** (`2.19 s`)
- Chromium WebGPU `packages/render/src/resolve/pass.browser.test.ts`: **1/1 file, 13/13 tests PASS** (`1.39 s`)
