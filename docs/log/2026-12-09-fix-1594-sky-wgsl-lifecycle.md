# 2026-12-09 — Fix SkyPass vs nearP.w division guard, standalone beginRenderPass view cleanup, and partial-targets viewport fallback (#1594)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1594
- **Branch:** `antigravity/fix-1594-sky-wgsl-lifecycle`

## What changed
- `packages/render/src/sky/sky.wgsl`:
  - Guarded `nearP.xyz / nearP.w` in `vs` via `validW = abs(nearP.w) > 1e-6; safeW = select(1.0, nearP.w, validW); out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);` (no eager div-by-zero UB).
- `packages/render/src/sky/pass.ts`:
  - Moved `#color.view`/`#depth.view` writes and standalone `beginRenderPass(this.#passDesc)` inside `try/finally` (`pass?.end()` + unconditional clearing of both views).
  - Validated `Number.isFinite(internalWidth/Height) && >= 1` before overriding `ctx.width`/`ctx.height` for coalesced `sharedColorPass` viewport/scissor.
- `packages/render/src/sky/lifecycle.test.ts`:
  - Added regression assertions covering partial-`targets` viewport fallback, `#color.view`/`#depth.view` cleanup on `beginRenderPass` throw, and WGSL `safeW` guard.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 434 files): PASS (0 errors)
- `@arcward/render` Node (`src/sky/`): 6/6 files, 36/36 tests PASS (`396 ms`)
- `@arcward/render` Chromium WebGPU (`src/sky/pass.browser.test.ts`): 1/1 file, 10/10 tests PASS (`783 ms`, `0.040 ms` CPU encode, 0 WebGPU validation errors)
