# 2026-12-10 — Noctilucent Clouds Polish (`?flags=noctilucent`, order 266)

**Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-noctilucent-polish`  
**Scope:** `packages/render/src/noctilucent/**` + this log file (strictly disjoint, zero `packages/core`, `packages/render/src/index.ts`, or `apps/` edits).

## What changed

1. **Hardware `shader-f16` (`nlcf16`/`nlcvec3`) with `f32` fallback (`pass.ts`, `noctilucent.wgsl`):**
   - Exported `buildNoctilucentShaderWgsl(useF16)`, `NOCTILUCENT_SHADER_WGSL`, `NOCTILUCENT_SHADER_F16_WGSL`, and `NOCTILUCENT_MAX_HDR_CAP`.
   - Detects `device.features?.has('shader-f16')` in `init()`, tracks `usingF16` getter & `lastUsedF16` field (reset in `destroy()`), supports sync `createRenderPipeline` fallback, and runs palette mixing & HDR clamping in `nlcf16`/`nlcvec3` while keeping ray direction, dome projection, gravity-wave coordinates, and `smoothstep` bounds strictly in `f32`.
2. **Hue-preserving HDR cap (`noctilucent.wgsl`):**
   - Replaced channel-clipping `min(palette * energy, vec3<f32>(nlc.params.y))` with hue-preserving `nlcClampHdr(rgb: nlcvec3, hdrCap: f32)` so electric-cyan / silver-blue noctilucent filaments preserve their signature `B > G > R` hue under bright twilight.
   - Zero `pow()`, zero screen-space derivatives, zero `meta:` fields, and strictly ordered `smoothstep(lo < hi)` bounds verified by regex test.
3. **O'Neill Option A/B parity + 5-arg `applySharedColorViewport` on BOTH coalesced & standalone passes (`model.ts`, `pass.ts`):**
   - Switched O'Neill check to `isCappedCylinder(ring)` + `windowBandPairCount(ring) > 0` so Option A (`bands: 1` or omitted) skips with `'cylinder-enclosed'` while Option B (even `6` & odd `3` -> `3L+3W`) renders cleanly through sky-facing glass strips.
   - Upgraded BOTH coalesced (`shared?.encoder && shared.hasDepth`) and standalone (`beginRenderPass`) paths to apply 5-arg `applySharedColorViewport(..., targetW, targetH, ctx.width, ctx.height)` inside nested `try/finally` clearing `#color.view` & `#depth.view`, plus `this.#ring ?? ctx?.ring` fallback.

## Verification & measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/noctilucent`: **4 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/noctilucent/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 6/6 PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/noctilucent/pass.browser.test.ts`):
  - **1/1 PASS (`149 ms`)**, `device.pushErrorScope('validation') === null`.
  - Blue-hour twilight `RGB = (577775, 1104557, 1452176)` (`B > G > R`), exact `0`-byte `reducedMotion` freeze across `+60 s`, daylight/deep-night/vacuum `0`-draw skips, Option A (`bands: 1`) `cylinder-enclosed` `0`-draw skip vs Option B (`bands: 6` & `3`) skylight render, early-Z occlusion (`sumRgb === 0`).
  - `1080p high` warm frame (`isSoftwareWebGpuAdapter`-guarded): `CPU = 0.0350 ms`, `raw = 0.0350 ms`, `factor = 1.00`, `intensity = 0.86`, `f16 = true`, `sw = false`.
