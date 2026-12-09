# 2026-12-09 — Fix InscriptionPass re-init brick/VRAM leak, stale prepass normalRoughness, view cleanup, WGSL normalize NaNs, and collinear OBB basis (#1476)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1476
- **Branch:** `antigravity/fix-1476-inscriptions-lifecycle`

## What changed
- `packages/render/src/inscriptions/pass.ts`:
  - `init()` now calls `this.destroy()`, resets `this.#destroyed = false`, falls back to sync `createRenderPipeline` when `createRenderPipelineAsync` is absent in minimal mocks, and checks `this.#initToken !== token || this.#destroyed` immediately after pipeline compilation before allocating GPU buffers/textures (eliminating the re-init-after-destroy brick and repeated-init VRAM leaks).
  - `encode()` gates `targets.views.normalRoughness` on `hifiCtx.prepassRan !== false` so skipped prepass frames do not bind stale normal/roughness data.
  - Wrapped `this.#colorAttachment.view` assignment and `beginRenderPass` inside `try/finally` with `pass?.end()` and unconditional `#colorAttachment.view = undefined` cleanup (also cleared in `destroy()`).
- `packages/render/src/inscriptions/inscriptions.wgsl`:
  - Added `dims.x <= 0 || dims.y <= 0` and `nrDims.x > 0 && nrDims.y > 0` guards with `max(... - 1, 0)` clamping.
  - Guarded `chiselN` and `frame.sunDir.xyz` normalizations with `len2 > 1e-8` before `inverseSqrt` so canceling gradients or dark-side zero sun vectors never inject NaN into HDR `rgba16float`.
- `packages/render/src/inscriptions/batch.ts`:
  - Computed a strictly normal-orthogonal fallback tangent in `buildBasis()` so collinear `(normal, tangent)` inputs (e.g. `[0, 1, 0]` / `[0, 1, 0]`) never collapse the OBB basis.
- `packages/render/src/inscriptions/inscriptions.test.ts`:
  - Added unit tests for collinear OBB basis orthonormality, WGSL dimension/normalize guards, stale async init cancellation, re-`init()` after `destroy()`, repeated `init()` cleanup, `prepassRan === false` fallback, and `beginRenderPass` throw view cleanup.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 426 files): PASS (0 errors)
- `@arcward/render` Node (`src/inscriptions/inscriptions.test.ts`): 1/1 file, 7/7 tests PASS (`401 ms`; pack 256->64 OBBs `0.0922 ms` vs `0.250 ms` real budget)
- `@arcward/render` Chromium WebGPU (`src/inscriptions/pass.browser.test.ts`): 1/1 file, 2/2 tests PASS (`994 ms`; `laptop p50=0.0640 ms p95=0.6093 ms`, `hero p50=0.0854 ms p95=0.4551 ms`, 0 WebGPU validation errors)
