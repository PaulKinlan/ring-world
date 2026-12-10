# 2026-12-10 — M3 Diegetic Sunlit Thermal Updraft Plumes Polish (`?flags=thermal-plumes`, order `338`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `@waterfalls`
- **Branch:** `antigravity/feat-render-thermal-plumes-polish`
- **Scope (`6` files, strictly inside `packages/render/src/thermal-plumes/**` + this log):**
  - `packages/render/src/thermal-plumes/plumes.ts`
  - `packages/render/src/thermal-plumes/plumes.wgsl`
  - `packages/render/src/thermal-plumes/pass.ts`
  - `packages/render/src/thermal-plumes/pass.test.ts`
  - `packages/render/src/thermal-plumes/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-thermal-plumes-polish.md`

## Summary of Changes

1. **Hardware `shader-f16` (`tpf16`/`tpvec3`) + Automatic `f32` Fallback (`plumes.wgsl`, `pass.ts`):**
   - Added `buildThermalPlumesShaderWgsl(useF16)`, `THERMAL_PLUMES_SHADER_WGSL`, and `THERMAL_PLUMES_SHADER_F16_WGSL`, selecting `shader-f16` automatically via `deviceHasShaderF16(device)` and exposing `usingF16` / `lastUsedF16` (both reset cleanly in `destroy()`).
   - Kept all vertex projection, helical ribbon coordinates, Henyey-Greenstein scattering, reversed-Z depth occlusion, and fragment wave modulation strictly in `f32`, scoping `tpf16`/`tpvec3` strictly to bounded fragment color shading and HDR capping.
2. **Hue-Preserving HDR Cap & WGSL Safety (`plumes.wgsl`, `plumes.ts`, `pass.test.ts`):**
   - Exported `THERMAL_PLUMES_HDR_CAP = 1.65` and added `tpClampHdr(rawCol, cap)` in `plumes.wgsl` so overlapping bright sunlit dust/spray ribbons preserve golden/alpine chroma without clipping toward white.
   - Pinned zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), zero `meta:`, and strictly ordered numeric `smoothstep(lo < hi)` across both `f32` and `f16` WGSL variants.
3. **Zero-Allocation O'Neill Option B `3L+3W` Multi-Tile Glass-Bay Exclusion (`plumes.ts`, `pass.ts`):**
   - Added `thermalPlumesOneillBandPairCount(ring)` (normalizing even `bands: 6`, odd `bands: 3`, and omitted `bands` on `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on open rings and Option A), `isThermalPlumeSOnOneillWindow(ring, absSM, marginM = 24)`, and multi-tile `isThermalPlumeOnOneillWindow(ring, pos, marginM = 24)`.
   - Excluded O'Neill Option B structural glass skylight strips (with `+-24 m` mullion safety margin) in both `generateSeededThermalPlumesInto` and `packThermalPlumesInto` (via optional `opts.ring`, wired zero-alloc via `this.#packOpts.ring = ring` in `pass.ts`).
4. **Real Apple Metal 3 Browser Test Hardening (`pass.browser.test.ts`):**
   - Wrapped both WebGPU tests in `device.pushErrorScope('validation')` / `expect(await device.popErrorScope()).toBeNull()`, asserted `usingF16` / `lastUsedF16` parity, added live Option B glass-bay exclusion coverage, and guarded the `1080p high` budget via `isSoftwareWebGpuAdapter(adapter)`.

## Verification & Measurements

- `pnpm biome check packages/render/src/thermal-plumes/`: **4 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/thermal-plumes/pass.test.ts`): **1/1 file, 6/6 PASS (`9 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/thermal-plumes/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`325 ms`)**
  - `0` WebGPU validation errors, exact `0`-byte `reducedMotion` freeze (`+45 s`), `TP_HW_DEPTH=1` readOnlyDepth parity (`<= 1` LSB), Option B glass-bay exclusion (`lastSkipReason = 'empty'`, `0` instances)
  - `1080p high`: `warm frame CPU = 0.080 ms`, `instances = 128`, `f16 = true`, `sw = false`
