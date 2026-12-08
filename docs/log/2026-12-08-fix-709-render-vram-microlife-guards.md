# 2026-12-08 — Fix #709 (`packages/render/src/{device/vram,micro-life}` guards & lifecycle)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #709 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-709-render-vram-microlife-guards`

## What I did

Audited newly-landed `packages/render/src/device/vram.ts` and `packages/render/src/micro-life/**` (staying strictly disjoint from #707 which owns `sky-delighters`):

1. **`packages/render/src/device/vram.ts`**:
   - Sanitized `readExtent3D` and `estimateTextureBytes` so non-finite extents, `mipLevelCount`, or `sampleCount` cannot return `NaN` and poison `VramTracker.#totalBytes`/`#bySubsystem`.
   - Capped `mipLevelCount` to `floor(log2(max(w, h, d))) + 1` and guarded `level >= 32` against JS `>>>` mod-32 shift wrap.
   - Guarded `VramTracker` `reportIntervalMs` and `maybeReport`/`forceReport` `nowMs` against `NaN` (which previously disabled rate limiting), plus finite byte guards in `#recordAllocation`.
   - Guarded `VramGovernor` `dwellMs`, `ceilingBytes` (rejecting `Infinity`), `evaluate(nowMs)`, and `wrapFrameHooks` `base.internalScale(...)` against `NaN`.
2. **`packages/render/src/micro-life/pass.ts`**:
   - Called `this.destroy()` at the start of `init()` so re-`init` destroys any prior `#paramsBuffer` and clears `#bindGroup`/`#boundFrameUniforms` (preventing leaks and stale bind groups).
   - Destroyed newly allocated `paramsBuffer` if `device.createRenderPipeline(...)` throws.
3. **`packages/render/src/micro-life/config.ts`**:
   - Guarded `clamp01`, `smoothstep`, `computeCameraWrapInto`, and `packMicroLifeUniforms` against non-finite inputs so `NaN` cannot bypass `MicroLifePass.encode()`'s fast-path skip or enter the GPU uniform buffer.
4. **Tests**:
   - Extended `packages/render/src/device/vram.test.ts` and `packages/render/src/micro-life/config.test.ts`.
   - Added `packages/render/src/micro-life/pass.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck` & `lint`: PASS (`tsc --noEmit`, `biome check .`, 279 files, 0 issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/device/ src/micro-life/`: PASS (**4/4** files, **19/19** tests in `198 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/device/vram.browser.test.ts src/micro-life/pass.browser.test.ts`: PASS (**2/2** files, **3/3** tests in `1.52 s`, warm CPU median `0.055 ms`)
