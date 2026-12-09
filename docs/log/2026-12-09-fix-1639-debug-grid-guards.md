# 2026-12-09 — Fix #1639 (`render/debug` eager-`select()` horizon div-by-zero, `clip.w`/`normalize` guards, view cleanup & sync pipeline fallback)

- **Tool / Model:** Antigravity (`gemini-4-neon`), worker `contracts`
- **Issue:** `#1639`
- **Branch:** `antigravity/fix-1639-debug-grid-guards`

## What changed
- `packages/render/src/debug/pass.ts`:
  - `DEBUG_GRID_WGSL`:
    - Guard `near.xyz / near.w` via `nearValidW = abs(near.w) > 1e-12` + `safeNearW = select(1.0, near.w, nearValidW)` and normalize `rawDir` via clamped `inverseSqrt(max(dirLen2, 1e-8))` (preserving strict uniform control flow ahead of `fwidth()`).
    - Eliminate eager-`select()` div-by-zero UB at the horizon (`dir.z == 0`) via `safeNegZ = max(-dir.z, 1e-4); let t = select(camH / safeNegZ, 1.0, miss);`.
    - Guard `clip.z / clip.w` via `clipValidW = abs(clip.w) > 1e-6` + `safeClipW = select(1.0, clip.w, clipValidW)`.
  - `DebugGridPass`:
    - Move `#color.view`, `#depth.view`, and `ctx.encoder.beginRenderPass(this.#desc)` inside `try/finally` (`pass?.end()` + unconditional view clearing).
    - Add synchronous `device.createRenderPipeline(...)` fallback when `device.createRenderPipelineAsync` is absent.
- `packages/render/src/debug/pass.test.ts`:
  - Add regression coverage for `beginRenderPass` throw view cleanup, sync `createRenderPipeline` fallback, and all `DEBUG_GRID_WGSL` guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit` & `biome check .`: PASS (`446` files, `0` issues)
- Node Vitest `src/debug/pass.test.ts`: PASS (**1/1 file, 3/3 tests**, `4 ms`)
- Chromium WebGPU `src/debug/pass.browser.test.ts` (Apple Metal 3): PASS (**1/1 file, 1/1 test**, `103 ms`, `0` validation errors)
