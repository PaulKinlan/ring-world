# Fix `#703`: Render Digging & Shader-Debug Lifecycle, Probe Race, Atlas Span, and Non-Finite Guards

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
- **Date:** 2026-12-08
- **Issue:** `#703` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-703-render-digging-shader-debug`

## What changed

Proactive audit and hardening of newly merged M2 `packages/render/src/digging/**` and `?flags=shader-debug` (`packages/render/src/shader-debug/**`):

1. **`packages/render/src/shader-debug/pass.ts`**
   - Added `#initToken` + `#destroyed` guards around `await device.createRenderPipelineAsync(...)` so calling `destroy()` mid-`init()` never leaks `#paramsBuffer` or leaves a zombie pass.
   - Released prior GPU resources and reset `#probe` on `init()`, fixing re-init leaks and reviving `requestProbe()` after `destroy()` -> `init()` recovery.
   - Sanitized non-finite `splitX`, `maxLogRange`, `evalDepthHeatmap`, and `evalDepthColor` inputs.
2. **`packages/render/src/shader-debug/probe.ts`**
   - Fixed generation race where stale `finishRead()` calls could clear `#reading` for a newer generation/device readback; incremented `#gen` on device swap and added `reset()`.
   - Tracked `#active` in-flight probe so `destroy()` and `reset()` immediately resolve pending in-flight promises to `null` instead of hanging if `onSubmittedWorkDone`/`mapAsync` stalls on device loss.
   - Guaranteed `safeUnmap()` on mapped readback buffers both on stale early-returns and inside `try/finally` around `getMappedRange()`.
   - Hardened `decodeProbeReadback` against `Infinity` depth and non-finite `worldPos`/`normal` components.
3. **`packages/render/src/digging/pass.ts`**
   - Released prior `DigAtlasPool`, `#paletteBuffer`, `#instanceBuffer`, and `#resident` state on `init()` to prevent 12+ MiB GPU leaks on re-init.
   - Sanitized non-finite/invalid constructor options (`maxChunks`, `maxVertexBytes`, `maxIndexBytes`, `maxUploadsPerFrame`, `uploadSliceMs`) and non-finite chunk `origin` coordinates / camera view distances so `NaN` cannot starve nearest-first uploads or corrupt instance buffers and front-to-back sorting.
   - Cleared `#draws`, `#pendingKeys`, `#pendingDist`, and `#preparedFrameSeq` on `clearChunks()`/`destroy()`.
4. **`packages/render/src/digging/atlas-pool.ts`**
   - Hardened `SpanAllocator.free` to reject non-integer/`NaN` offsets and sizes (`RangeError`) instead of corrupting `#free` and `#used`.
   - Fixed `DigAtlasPool.upsert` to slice and upload strictly `mesh.indexCount` elements (never `indices.length`) so oversized scratch `Uint32Array` views cannot overflow adjacent atlas spans, validated integer counts and buffer lengths, and destroyed `vertexBuffer` if `indexBuffer` creation throws.
5. **`packages/render/src/digging/surface-nets.ts`**
   - Hardened `encodeSnorm8`, `writeTrilinearNormal`, `normalAt`, `snapBoundaryToHeightField`, and `emitQuad` (`!Number.isFinite(areaSq) || areaSq <= 1e-18`) against `NaN`/`±Infinity` inputs.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 279 files, 0 issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/atlas-pool.test.ts src/digging/surface-nets.test.ts src/digging/pass.test.ts src/shader-debug/pass.test.ts`: PASS (`4/4` files, `24/24` tests; 32^3 noisy chunk median `1.53 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts src/shader-debug/pass.browser.test.ts`: PASS (`2/2` files, `7/7` tests; 64-chunk warm frame CPU median `0.045 ms`)
