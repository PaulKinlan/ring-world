# 2026-12-10 — M3 Local GPU-Instanced Micro-Life Polish (`?flags=micro-life`, order `320`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `@waterfalls`
- **Branch:** `antigravity/feat-render-micro-life-polish`
- **Scope (`6` files, strictly inside `packages/render/src/micro-life/**` + this log):**
  - `packages/render/src/micro-life/config.ts`
  - `packages/render/src/micro-life/micro-life.wgsl`
  - `packages/render/src/micro-life/pass.ts`
  - `packages/render/src/micro-life/pass.test.ts`
  - `packages/render/src/micro-life/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-micro-life-polish.md`

## Summary of Changes

1. **Hardware `shader-f16` (`mlf16`/`mlvec3`) + Automatic `f32` Fallback (`micro-life.wgsl`, `pass.ts`):**
   - Added `buildMicroLifeShaderWgsl(useF16)`, `MICRO_LIFE_SHADER_WGSL`, and `MICRO_LIFE_SHADER_F16_WGSL`, selecting `shader-f16` automatically via `deviceHasShaderF16(device)` and exposing `usingF16` / `lastUsedF16` (both reset cleanly in `destroy()`).
   - Replaced global `GPUShaderStage`/`GPUBufferUsage` references with safe numeric WebGPU bitflags.
   - Kept vertex torus wrap, frustum & depth culling, billboard projection, and fragment reversed-Z depth test strictly in `f32`, scoping `mlf16`/`mlvec3` strictly to bounded fragment color scaling and HDR capping.
2. **Hue-Preserving HDR Cap & WGSL Safety (`micro-life.wgsl`, `config.ts`, `pass.test.ts`):**
   - Exported `MICRO_LIFE_HDR_CAP = 2.4` and added `mlClampHdr(rawCol, cap)` in `micro-life.wgsl` so bright fireflies and backlit pollen retain warm gold/chartreuse hue instead of clipping to white.
   - Pinned zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), zero `meta:`, and strictly ordered numeric `smoothstep(lo < hi)` across both `f32` and `f16` WGSL variants.
3. **Exact `0`-Byte `reducedMotion` Freeze (`config.ts`, `pass.ts`, `pass.browser.test.ts`):**
   - Added `MicroLifeOptions`, `createMicroLifePass(opts?)`, `reducedMotion` getter, and `setReducedMotion(enabled)` on `MicroLifePass`.
   - Extended `packMicroLifeUniforms(..., reducedMotion = false)` to freeze `timeS = 0` and `maxPulseHz = 0`, producing exact `0`-byte pixel-identical frames across advancing `timeS` while keeping fireflies/pollen gently visible.
4. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Glass-Bay Honesty (`config.ts`, `pass.ts`):**
   - Added `microLifeOneillBandPairCount(ring)` (normalizing even `bands: 6`, odd `bands: 3`, and omitted `bands` on `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on open rings and Option A) + multi-tile `isMicroLifeOnOneillWindow(ring, pos)` wired into `MicroLifePass.encode()` so structural glass bays fast-skip with `0` GPU draws while land strips stay active.
5. **Standalone 5-Arg `applySharedColorViewport` & Metal 3 Browser Test Hardening (`pass.ts`, `pass.browser.test.ts`):**
   - Added 5-arg `applySharedColorViewport(rp, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on the standalone `beginRenderPass` path inside the nested `try/finally` view cleanup.
   - Hardened `pass.browser.test.ts` with `device.pushErrorScope('validation') === null`, `usingF16`/`lastUsedF16` assertions, exact `0`-byte `reducedMotion` freeze (`+40 s`), live Option B glass-bay skip + land-strip active draw, and `isSoftwareWebGpuAdapter(adapter)`-guarded warm frame budget.

## Verification & Measurements

- `pnpm biome check packages/render/src/micro-life/`: **5 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/micro-life/`): **2/2 files, 11/11 PASS (`312 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/micro-life/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`371 ms`)**
  - `0` WebGPU validation errors, exact `0`-byte `reducedMotion` freeze (`+40 s`), Option B glass-bay `0`-draw skip + land-strip active draw, reversed-Z occlusion, coalesced & standalone dynres verified
  - Warm frame CPU: `best = 0.145 ms`, `normalised = 0.145 ms` (`factor = 1.00`, `f16 = true`, `sw = false`)
