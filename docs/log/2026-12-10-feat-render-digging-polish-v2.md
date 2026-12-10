# 2026-12-10 — M5 Voxel Excavation Render Pass Polish (`?flags=digging`, `packages/render/src/digging/**`)

- **Agent / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-digging-polish`
- **Scope (`5` files):**
  - `packages/render/src/digging/digging.wgsl`
  - `packages/render/src/digging/pass.ts`
  - `packages/render/src/digging/pass.test.ts`
  - `packages/render/src/digging/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-digging-polish.md`

## What Changed

1. **Hue-Preserving Finite HDR Radiance Cap & `f16` Overflow Guard (`digging.wgsl`):**
   - Added `DIGGING_HDR_CAP = 8.0` and `clampDigHdr(rawRgb)` in `f32` right before returning from `shadeDigFragment(in)`, blocking `NaN` / `+Inf` fireflies into `rgba16float` Bloom / ACES while staying bit-identical for normal `[0, 8.0]` excavation pixels.
   - Clamped `frame.sunColor.rgb * frame.sunDir.w` to `[0, 65000]` before casting to `vec3<hf>` and guarded `specDenomH * specDenomH` (`>= 1e-4`) so extreme HDR light never overflows IEEE-754 `f16`.
2. **Zero-Allocation Multi-Tile O'Neill Option B `3L+3W` Glass-Bay Honesty (`pass.ts`):**
   - Added pure exported helpers `diggingOneillBandPairCount(ring)` (normalizing even `bands: 6`, odd `bands: 3`, and defaulted `oneill-banded-v1` with omitted `bands` -> `3` pairs; `0` on Open Rings and solid Option A cylinders) and `isDiggingPosInOneillWindow(ring, pos)` using `absS(pos)` + `floorMod` with a `1.5%` structural seam margin.
   - Wired zero-allocation Option B glass-bay exclusion into `#prepareFrame(ctx)` (reusing `#originScratch` centered on each chunk's `s` midpoint) and exposed `excludedOptionB` in `DiggingPassStats`.
3. **Standardized Pass Surface & 5-Arg Dynamic-Resolution Viewports (`pass.ts`):**
   - Exported `DIGGING_HDR_CAP = 8.0`, `DIGGING_SHADER_WGSL`, `DIGGING_SHADER_F16_WGSL`, and named `createDiggingPass(options?)`.
   - Added `usingF16` getter (set after `#initToken`/`#destroyed` guard, reset to `false` in `#releaseGpuResources()` / `destroy()`), `pendingSpecializedPipelineCount` getter, `reducedMotion` option/getter/setter, and safe numeric WebGPU bitflags.
   - Upgraded both coalesced and standalone `applySharedColorViewport` calls to the standardized 5-arg form `(encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` inside nested `try / finally` view cleanup.
4. **Unit & Real Apple Metal 3 Chromium WebGPU Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned `DIGGING_HDR_CAP`, zero `pow()`, strictly ordered numeric `smoothstep(lo < hi)`, `usingF16` lifecycle, `reducedMotion`, `pendingSpecializedPipelineCount`, and multi-tile Option B glass-bay exclusion.
   - Verified `DIGGING_SHADER_F16_WGSL` compile, `0` GPU validation errors (`pushErrorScope('validation') === null`), `waitForPendingPipelines()`, `0`-byte `reducedMotion` freeze, and Option B glass-bay skip vs Land Strip draw on real Apple Metal 3.

## Verification

- `pnpm exec biome check packages/render/src/digging/`: **12 files, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/digging/`, `src/frame/passes.test.ts`): **4/4 files, 33/33 PASS** (`32^3` noisy chunk Surface Nets `best = 0.267 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/digging/pass.browser.test.ts`): **1/1 file, 5/5 PASS (`654 ms`, `0` GPU validation errors; 64-chunk warm frame CPU `0.175 ms`, `f16 = true`, `sw = false`, `frozenDiffBytes = 0`, `excludedOptionB = 1`, `drawn = 1`)**
