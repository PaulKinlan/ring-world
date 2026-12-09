# 2026-12-09 — `perf(render/digging)` coalesce `DiggingPass` into M1.5 `sharedColorPass` (`#1217`, `Refs #736`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Issue:** `#1217` (`Refs #736`)
- **Branch:** `antigravity/perf-1217-digging-coalesce`

## What changed

Strictly scoped to 3 files (`packages/render/src/digging/{pass.ts,pass.test.ts}` + this log):

1. **`packages/render/src/digging/pass.ts`**
   - Coalesces `DiggingPass.encode()` directly into `ctx.sharedColorPass` (`0` extra `beginRenderPass` calls, resetting `setViewport`/`setScissorRect` to `(fbW, fbH)` when valid) whenever `useEqual && shared?.hasDepth`, using `#litEqualPipeline` / `#debugEqualPipeline` (`depthWriteEnabled: false`, `depthCompare: 'equal'`, compatible with `depthReadOnly: true`).
   - Preserves standalone `beginRenderPass` fallback when `!useEqual` or `!shared?.hasDepth`, clearing `#colorAttachment.view`, `#depthEqualAttachment.view`, and `#depthWriteAttachment.view` inside `finally` so no stale `GPUTextureView` references are retained between frames.
   - Keeps the M1.5 opaque+sky lit chain (`Terrain -> Digging -> GroundCover -> Trees -> HorizonSkirt -> HifiSky -> SkyDelighters`) in one unbroken TBDR tile pass even when carved chunks are resident.
2. **`packages/render/src/digging/pass.test.ts`**
   - Adds unit tests verifying `sharedColorPass` coalescing (`0` `beginRenderPass` calls, viewport/scissor reset, `digging-lit-equal` pipeline, no `.end()` on shared pass), depthless (`!shared.hasDepth`) and `!prepassRan` standalone fallbacks, and attachment view cleanup in `finally`.

## Checks

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render typecheck` & `lint` (`361` files, `0` issues): **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/`: **3/3 files, 23/23 tests PASS** (`539 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts src/frame/hifi.browser.test.ts`: **2/2 files, 8/8 tests PASS** (`1.75 s`; 64-chunk warm CPU `0.105 ms` vs `0.5 ms` budget)
- `node tools/bench/gpu-checks/m2-digging-mesh.ts --headless --no-shots --seconds=1.5`: `0` WebGPU uncaptured errors, `0` console errors, `0` page errors (`render.encode p50 = 0.083 ms`, hero `1.188 ms <= 1.20 ms` PASS).
