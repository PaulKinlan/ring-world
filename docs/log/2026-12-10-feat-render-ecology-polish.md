# 2026-12-10 — M3 Ecological Vitality, Pollen & Moisture Spores Polish (`?flags=ecology`, order `325`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `@waterfalls`
- **Branch:** `antigravity/feat-render-ecology-polish`
- **Scope (`6` files, strictly inside `packages/render/src/ecology/**` + this log):**
  - `packages/render/src/ecology/types.ts`
  - `packages/render/src/ecology/ecology.wgsl`
  - `packages/render/src/ecology/pass.ts`
  - `packages/render/src/ecology/pass.test.ts`
  - `packages/render/src/ecology/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-ecology-polish.md`

## Summary of Changes

1. **Hardware `shader-f16` (`ecof16`/`ecovec3`) + Automatic `f32` Fallback (`ecology.wgsl`, `pass.ts`):**
   - Added `buildEcologyShaderWgsl(useF16)`, `ECOLOGY_SHADER_WGSL`, and `ECOLOGY_SHADER_F16_WGSL`, selecting `shader-f16` automatically via `deviceHasShaderF16(device)` and exposing `usingF16` / `lastUsedF16` (both reset cleanly in `destroy()`).
   - Replaced global `GPUShaderStage`/`GPUBufferUsage` lookups with safe numeric WebGPU bitflags.
   - Kept vertex torus wrap, frustum & depth culling, billboard projection, and fragment reversed-Z depth test strictly in `f32`, scoping `ecof16`/`ecovec3` strictly to bounded fragment color scaling and HDR capping.
2. **Hue-Preserving HDR Cap & WGSL Safety (`ecology.wgsl`, `types.ts`, `pass.test.ts`):**
   - Exported `ECOLOGY_HDR_CAP = 2.2` and added `ecoClampHdr(rawCol, cap)` in `ecology.wgsl` so bright seasonal pollen & twilight spores retain vibrant hue instead of clipping to white.
   - Removed the stray `pow(` mention in comments and pinned zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), zero `meta:`, and strictly ordered numeric `smoothstep(lo < hi)` across both `f32` and `f16` WGSL variants.
3. **Exact `0`-Byte `reducedMotion` Freeze (`types.ts`, `pass.browser.test.ts`):**
   - Updated `packEcologyUniformsInto` to freeze `timeS = 0` under `reducedMotion` (while preserving `blend.driftScale = 0.15` for existing workbench/unit contracts), producing exact `0`-byte pixel-identical frames across `+40 s` while keeping ecological motes gently visible.
4. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Glass-Bay Honesty (`types.ts`, `pass.ts`):**
   - Added `ecologyOneillBandPairCount(ring)` (normalizing even `bands: 6`, odd `bands: 3`, and omitted `bands` on `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on open rings and Option A) + multi-tile `isEcologyOnOneillWindow(ring, pos)`.
   - Added `'oneill-window'` to `EcologySkipReason` and wired `isEcologyOnOneillWindow(ring, ctx.view)` into `EcologyPass.encode()` so structural glass bays fast-skip with `0` GPU draws while land strips stay active.
5. **Real Apple Metal 3 Browser Test Hardening (`pass.browser.test.ts`):**
   - Wrapped WebGPU assertions in `device.pushErrorScope('validation') === null`, verified `usingF16` / `lastUsedF16` parity, exact `0`-byte `reducedMotion` freeze (`+40 s`), live Option B glass-bay skip (`oneill-window`) + land-strip active draw, and guarded the warm frame budget via `isSoftwareWebGpuAdapter(adapter)`.

## Verification & Measurements

- `pnpm biome check packages/render/src/ecology/`: **6 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/ecology/`): **2/2 files, 9/9 PASS** (`encode CPU: best = 0.0895 ms, norm = 0.0520 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/ecology/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`383 ms`)**
  - `0` WebGPU validation errors, exact `0`-byte `reducedMotion` freeze (`+40 s`), Option B glass-bay `0`-draw skip (`oneill-window`) + land-strip active draw, reversed-Z occlusion, coalescing verified
  - Warm frame CPU+submit: `best = 0.140 ms`, `normalised = 0.140 ms` (`factor = 1.00`, `f16 = true`, `sw = false`)
