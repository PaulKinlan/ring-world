# 2026-12-09 — Fix WaterfallsPass WGSL pow(0) UB, depthTex dim guards, standalone beginRenderPass view cleanup, and partial-targets viewport fallback (#1571)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1571
- **Branch:** `antigravity/fix-1571-waterfalls-wgsl-lifecycle`

## What changed
- `packages/render/src/waterfalls/waterfalls.wgsl`:
  - Replaced `pow(v, 1.85)` at lip vertices (`v == 0`) and `pow(max(0.0, dot(V, -L)), 2.5)` on non-backlit pixels with `select(0.0, pow(max(x, 1e-6), exp), x > 1e-6)` to eliminate WGSL `pow(0, non-int)` undefined behavior.
  - Added `dims.x <= 0 || dims.y <= 0` early returns in `readSceneDistM()` and `occludedBySceneDepth()` and guarded `wallDist / max(absDy, 1e-9)`.
- `packages/render/src/waterfalls/pass.ts`:
  - Moved `#colorAttachment.view` assignment & standalone `beginRenderPass(this.#passDesc)` inside `try/finally` (`pass?.end()` + unconditional view clearing).
  - Validated `Number.isFinite(internalWidth/Height) && >= 1` before overriding `widthPx`/`heightPx` for coalesced `sharedColorPass` viewport/scissor.
- `packages/render/src/waterfalls/pass.test.ts`:
  - Added regression assertions covering partial-`targets` viewport fallback, `#colorAttachment.view` release on `beginRenderPass` throw, and WGSL `pow(max(...))` + `dims > 0` guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 434 files): PASS (0 errors)
- `@arcward/render` Node (`src/waterfalls/`): 5/5 files, 23/23 tests PASS (`318 ms`)
- `@arcward/render` Chromium WebGPU (`src/waterfalls/pass.browser.test.ts`): 1/1 file, 5/5 tests PASS (`909 ms`; golden `0.00% pixels differ`, 0 WebGPU validation errors)
