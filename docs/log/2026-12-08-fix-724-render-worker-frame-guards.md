# 2026-12-08 — Fix #724 (`packages/render/src/worker.ts` and `frame/{capture,output,uniforms}.ts` lifecycle & guards)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `@terrain-fix`)
**Issue:** #724 (`bug`, `found`, `size-S`)
**Branch:** `antigravity/fix-724-render-worker-frame-guards`

## Summary

Hardened `packages/render/src/worker.ts` and `packages/render/src/frame/{capture,output,uniforms}.ts` (strictly excluding `renderer.ts` and `hifi-hooks.ts` to remain 100% disjoint from open PR #702):

1. **`packages/render/src/worker.ts`**:
   - Tracks `initializing` to prevent duplicate `init` messages arriving while `await r.start()` is pending from spawning duplicate `Renderer`s.
   - `stop()` cancels any scheduled `requestAnimationFrame`/`setTimeout`, removes the `scope` `'message'` listener, clears `early`, unregisters and closes `view`'s `snapshotPort`, and destroys the `Renderer`.
   - Guards `onMessage`, `apply`, `post`, and `init()`'s `catch` against running after `stop()`, and adds a rejection handler on `probeShaderDebug(...)` so lost-device probe errors never cause unhandled rejections.
2. **`packages/render/src/frame/capture.ts`**:
   - Validates positive integer `width` in `alignedBytesPerRow` (`RangeError`).
   - Validates positive integer `width`/`height`, integer `bytesPerRow >= width * 4`, and `src.byteLength >= (height - 1) * bytesPerRow + width * 4` in `unpackReadbackRows` (`RangeError`).
3. **`packages/render/src/frame/output.ts`**:
   - `CanvasOutput.resize` sanitizes non-finite and `<= 0` extents via `sanitizeExtent` (matching `TextureOutput`).
4. **`packages/render/src/frame/uniforms.ts`**:
   - `FrameUniformWriter.write()` sanitizes non-finite viewport, jitter, camera, exposure, compensation, frameIndex, wind, and artDials inputs so GPU `FrameUniforms` and `#prev*` temporal history state never turn `NaN`; treats non-finite camera displacement `dist` as a teleport reset.
5. **Tests**:
   - Added `packages/render/src/worker.test.ts` (new), plus regression tests in `frame/capture.test.ts` and `frame/uniforms.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 291 files, 0 issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/worker.test.ts src/frame/capture.test.ts src/frame/uniforms.test.ts`: **3/3** files, **9/9** tests PASS (`722 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/capture.browser.test.ts src/frame/worker.browser.test.ts`: **2/2** files, **3/3** tests PASS (`6.14 s`)
