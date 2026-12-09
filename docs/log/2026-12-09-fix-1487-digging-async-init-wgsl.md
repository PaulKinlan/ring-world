# 2026-12-09 — Harden `DiggingPass` Async Init, View Cleanup, Dedup, and WGSL NaN Guards (`#1487`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)  
**Issue:** `#1487` (`bug(render/digging): compile pipelines asynchronously with #initToken before VRAM allocation, harden standalone view cleanup & frameSeq dedup, and guard WGSL normalizations/internalSize`)  
**Branch:** `antigravity/fix-1487-digging-async-init-wgsl`

## Root Causes

Auditing `packages/render/src/digging/{pass.ts,digging.wgsl}` surfaced five runtime/lifecycle issues:

1. **5 synchronous `createRenderPipeline()` calls + pre-compile 12 MiB VRAM allocation + unfenced `init()`:** `DiggingPass.init()` allocated `DigAtlasPool` (12 MiB VRAM), `paletteBuffer`, and `instanceBuffer` before compiling 5 render pipelines synchronously on the main thread, with no `#initToken` cancellation guard for mid-init `destroy()` or overlapping `init()`.
2. **Standalone `beginRenderPass` attachment view leak on throw:** `#colorAttachment.view`, `#depthEqualAttachment.view`, and `#depthWriteAttachment.view` were assigned outside `try`, leaving views pinned if `beginRenderPass()` threw.
3. **Partial-`targets` viewport fallback:** Coalesced `sharedColorPass` viewport sizing used `ctx.targets?.internalWidth ?? ctx.width` without checking `Number.isFinite(...) && >= 1`, failing to fall back when `internalWidth` was `0` or `NaN`.
4. **Double `#prepareFrame()` / `#drainUploads()` when `frameSeq === undefined`:** `#preparedFrameSeq` stored `-1` when `frameSeq` was undefined, causing `encode()` to re-run `#prepareFrame()` (and drain a second upload batch) on the same encoder after `prepass()`.
5. **Unguarded WGSL normalizations & `internalSize` fallback (`digging.wgsl`):** `cylinderRotateNormal(...)`, `in.worldNormal`, `in.localNormal`, `frame.sunDir.xyz`, and `baseLocalN - tangGrad` were normalized without zero-length guards (`len2 > 1e-8`), and `frame.internalSize.zw` lacked a fallback to `frame.viewport.zw` when `frame.internalSize <= 0.5`.

## Changes

- `packages/render/src/digging/pass.ts`:
  - Compiles all 5 pipelines in parallel via `Promise.all` using `device.createRenderPipelineAsync` (falling back to `device.createRenderPipeline` for minimal mocks), fences with monotonic `#initToken` (also bumped in `destroy()`), and allocates `DigAtlasPool` + uniform/instance buffers only *after* async pipeline compilation succeeds and `#initToken` is still current.
  - Moves standalone attachment view writes and `beginRenderPass()` inside `try/finally` calling `pass?.end()` and clearing all three attachment views unconditionally.
  - Validates `ctx.targets.internalWidth/Height` with `Number.isFinite(...) && >= 1` before overriding `ctx.width/height` on the coalesced `sharedColorPass` path.
  - Tracks `#preparedEncoder` alongside `#preparedFrameSeq` so same-frame `prepass()` -> `encode()` deduplicates even when `frameSeq === undefined`.
- `packages/render/src/digging/digging.wgsl`:
  - Adds zero-length normalization guards (`len2 > 1e-8`) for `cylinderRotateNormal(...)`, `in.worldNormal`, `in.localNormal`, `frame.sunDir.xyz`, and `baseLocalN - tangGrad`, plus `frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5` fallback to `frame.viewport.zw` in `shadeDigFragment` and `fsPrepass`.
- `packages/render/src/digging/pass.test.ts`:
  - Adds regression tests for parallel `createRenderPipelineAsync` + mid-init `destroy()` zero-VRAM cancellation, partial-`targets` viewport fallback, `beginRenderPass` throw view cleanup, `frameSeq === undefined` `prepass()` -> `encode()` upload deduplication, and WGSL guards.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `pnpm --filter @arcward/render exec biome check .` — PASS (`428` files, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/` — PASS (**3/3 files, 24/24 tests**, `519 ms`; `32^3` noisy chunk mesh `0.256 ms` vs `2 ms` budget).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts` — PASS (**1/1 file, 4/4 tests**, `559 ms`; `64-chunk warm frame CPU best=0.150 ms` vs `0.5 ms` budget).
