# 2026-12-10 — Arch Sunbeams Polish (`?flags=arch-sunbeams`, order 342)

**Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-arch-sunbeams-polish`  
**Scope:** `packages/render/src/arch-sunbeams/**` + this log file (strictly disjoint, zero `packages/core`, `packages/render/src/index.ts`, or `apps/` edits).

## What changed

1. **Hardware `shader-f16` (`sbf16`/`sbvec3`) with `f32` fallback (`pass.ts`, `sunbeams.wgsl`):**
   - Exported `buildArchSunbeamsShaderWgsl(useF16)`, `ARCH_SUNBEAMS_SHADER_WGSL`, `ARCH_SUNBEAMS_SHADER_F16_WGSL`, and `ARCH_SUNBEAMS_HDR_CAP = 1.85`.
   - Detects `device.features?.has('shader-f16')` in `init()`, tracks `usingF16` getter & `lastUsedF16` field (reset in `destroy()`), and runs palette/color varyings and fragment color/HDR math in `sbf16`/`sbvec3` while keeping world/cylinder/clip/depth/uv/phase coordinates strictly in `f32`.
   - Preserves sequential `SB_HW_DEPTH=0` (depthless) and `SB_HW_DEPTH=1` (read-only-depth hardware Early-Z `greater-equal`) pipeline compilation, safe numeric WebGPU bitflags, and 5-arg `applySharedColorViewport` on both coalesced and standalone `beginRenderPass` inside nested `try/finally`, plus `this.#ring ?? ctx?.ring` fallback.
2. **Hue-preserving HDR cap + power-free Tyndall core mist glow (`sunbeams.ts`, `sunbeams.wgsl`):**
   - Added hue-preserving `sbClampHdr(rgb: sbvec3)` (`SB_HDR_CAP = 1.85`) and subtle power-free Tyndall core mist glow (`(1.0 - smoothstep(0.0, 0.42, absU)) * smoothstep(0.08, 0.42, v) * (1.0 - smoothstep(0.55, 0.98, v)) * 0.16`).
   - Zero `pow()`, zero screen-space derivatives, zero `meta:` fields, and strictly ordered `smoothstep(lo < hi)` bounds verified by regex test.
3. **Exact `0`-byte `reducedMotion` freeze (`sunbeams.ts`):**
   - Zeroes `uniformOut[1]` (`timeS`) and `uniformOut[3]` (`driftHz`) when `reducedMotion` is enabled so frames separated by `+60 s` are byte-for-byte identical.
4. **O'Neill Option A & Option B skip (`sunbeams.ts`):**
   - Added `'cylinder-shielded'` to `SunbeamPackSkipReason` and wired `isCappedCylinder(ring)` so O'Neill Option A (`bands: 1`) and Option B (even `6` & odd `3`) fast-skip with `0` draws and `0` added energy.

## Verification & measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/arch-sunbeams`: **4 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/arch-sunbeams/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/arch-sunbeams/pass.browser.test.ts`):
  - **1/1 PASS (`317 ms`)**, `device.pushErrorScope('validation') === null`.
  - Exact `0`-byte `reducedMotion` pixel diff across `+60 s`, O'Neill Option A & Option B (`bands: 1, 6, 3`) `cylinder-shielded` `0`-draw skip (`sumRgb === 0`), reversed-Z near occlusion (`sumRgb === 0`), coalesced into `sharedColorPass`.
  - `1080p high` warm encode (`isSoftwareWebGpuAdapter`-guarded): `ms = 0.1300`, `normalisedMs = 0.1300`, `runnerFactor = 1.00`, `f16 = true`, `sw = false`.
