# Guard `Renderer.resize` non-finite inputs and clean partial GPU allocations on `#setup()` failure (PR 2/2, Closes #926)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** #926 (PR 2/2 — `packages/render/src/frame/renderer.ts`, paired with PR 1/2 #933 for `worker.ts`)
- **Branch:** `antigravity/fix-926-renderer-setup`

## What changed

- **`packages/render/src/frame/renderer.ts`**
  - Hardened `Renderer.resize(width, height, dpr)`: returns early without mutating `#width`/`#height` or calling `#out?.resize` when `width`, `height`, or `dpr` is non-finite (`NaN`, `±Infinity`) or `<= 0`; clamps finite products (including float64 overflow like `1e308 * 2`) safely into `[1, maxTextureDimension2D]`. Also sanitized non-finite constructor `opts.size` dimensions and guarded `if (this.#width > 0 && this.#height > 0)` in `#setup()`.
  - Wrapped `#setup()` GPU resource creation (`CanvasOutput`/`TextureOutput`, `#uniformBuffer`, `ToneMap`, `GpuTimer`) in a `try / catch` block using local variables before committing instance fields and attaching `device.lost`. On any throw (`NoWebGpuError`, buffer/pipeline/timer OOM), destroys any created `timer`, `uniformBuffer`, `out`, and `device` inside isolated `try / catch` guards, nulls instance fields, and rethrows.
- **`packages/render/src/frame/renderer.test.ts`**
  - Added Node unit tests covering pre-start & post-start `resize()` with `NaN`, `±Infinity`, `0`, negative dimensions, and float64 overflow clamping, plus `#setup()` rollback when `CanvasOutput`, `#uniformBuffer`, `ToneMap`, or `GpuTimer` throws.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 338 files)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/`: 9/9 files, 46/46 tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts`: 1/1 file, 9/9 tests PASS
