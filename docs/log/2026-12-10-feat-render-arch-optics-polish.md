# 2026-12-10 — Arch Optics Polish (`?flags=arch-optics`, order 262)

**Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-arch-optics-polish`  
**Scope:** `packages/render/src/arch-optics/**` + this log file (strictly disjoint, zero `packages/core`, `packages/render/src/index.ts`, or `apps/` edits).

## What changed

1. **Hardware `shader-f16` (`aof16`/`aovec3`) with `f32` fallback (`pass.ts`, `arch-optics.wgsl`):**
   - Exported `buildArchOpticsShaderWgsl(useF16)`, `ARCH_OPTICS_SHADER_WGSL`, and `ARCH_OPTICS_SHADER_F16_WGSL`.
   - Detects `device.features?.has('shader-f16')` in `init()`, tracks `usingF16` getter & `lastUsedF16` field (reset in `destroy()`), and runs star/tint/glint/terminator/cloud RGB accumulation & HDR clamping in `aof16`/`aovec3` while keeping ray-cylinder intersection, uniform-flow `dpdx`/`dpdy`, `atan2`, `lightSampleAtVec4x4`, and `aoNoise3`/`aoFbm3` coordinates strictly in `f32`.
2. **Hue-preserving HDR cap + power-free rim-wall limb scatter sheen (`model.ts`, `arch-optics.wgsl`):**
   - Exported `ARCH_OPTICS_HDR_CAP = 2.4` packed into `uniforms[19]` (`ao.gains.w`) with hue-preserving `aoClampHdr(rgb: aovec3, hdrCap: f32)` in `arch-optics.wgsl`.
   - Added subtle power-free atmospheric rim-wall edge scatter sheen (`smoothstep(0.74, 0.99, abs(uSample))`, gated with `cloudGain > 0.001 && atmoFactor > 0.005 && hitLight.skyLight > 0.015` so isolated terminator/glint debug tests stay untouched).
   - Zero `pow()`, zero `meta:` fields, and strictly ordered `smoothstep(lo < hi)` bounds verified by regex test.
3. **Standalone 5-arg `applySharedColorViewport`, `isCappedCylinder` Option A/B skip, and WebGPU hygiene (`pass.ts`, `model.ts`):**
   - Upgraded `encode()` to call 5-arg `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on **both** coalesced (`sharedColorPass`) and standalone (`ownPass`) passes, guard `!ctx.frameUniforms` and standalone `!ctx.colorView || !ctx.depthView || !ctx.encoder`, resolve `this.#ring ?? ctx.ring` (preserving `setRing()` precedence), and use numeric WebGPU bitflags (zero DOM global dependency).
   - Exposed `get reducedMotion(): boolean` and wired `isCappedCylinder(ring)` in `shouldSkipArchOptics` covering O'Neill Option A (`bands: 1`) and Option B (even `6` & odd `3`).

## Verification & measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/arch-optics`: **4 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/arch-optics/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/arch-optics/pass.browser.test.ts`):
  - **1/1 PASS (`477 ms`)**, `device.pushErrorScope('validation') === null`.
  - Exact `0`-byte `reducedMotion` freeze (`rmDiff === 0`), live drift when `reducedMotion = false` (`animDiff > 20`), O'Neill Option A & Option B (`bands: 1, 6, 3`) `0`-draw skip, reversed-Z early-Z occlusion (`sumRgb === 0`).
  - Warm frame CPU (`160x90`): `0.088 ms` (`fullTotal = 24774`, `termRGB = 9636/5382/2018`, `f16 = true`, `sw = false`).
  - `1080p high` warm encode (`isSoftwareWebGpuAdapter`-guarded): `ms = 0.0400`, `normalisedMs = 0.0400`, `runnerFactor = 1.00`, `f16 = true`, `sw = false`.
