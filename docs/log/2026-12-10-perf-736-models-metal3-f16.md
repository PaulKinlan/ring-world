# 2026-12-10 — `#736` Apple Metal 3 `shader-f16` expansion for `packages/render/src/models/`

- **Tool / Model:** `worldgen-terrain` (`[antigravity gemini-4-neon-high]`)
- **Issue:** `Refs #736`
- **Branch:** `antigravity/perf-736-models-metal3-f16`

## Summary

Expanded Apple Metal 3 `shader-f16` (`f16`) precision coverage across the instanced 3D model pass and colour-free procedural material shader (`packages/render/src/models/`), while preserving full `f32` fallback parity and keeping all world/instance transforms, clip positions, depth, shadow projections, normals, 3D noise lattice coordinates, and HDR clamping in `f32`.

## Owned Files Changed

- `packages/render/src/models/material/material.wgsl.ts`
- `packages/render/src/models/material/material.test.ts`
- `packages/render/src/models/material/material.browser.test.ts`
- `packages/render/src/models/model.wgsl.ts`
- `packages/render/src/models/model.wgsl.test.ts`
- `packages/render/src/models/pass.ts`
- `packages/render/src/models/pass.test.ts`
- `packages/render/src/models/pass.browser.test.ts`
- `docs/log/2026-12-10-perf-736-models-metal3-f16.md`

## Technical Changes

1. **Colour-free procedural material in `f16` (`material/material.wgsl.ts`):**
   - Added `ModelMaterialWgslOptions` (`useF16`, `emitEnableDirective`) and clean `mmf16` / `mmvec2` / `mmvec3` / `mmvec4` precision aliases (defaulting to `f32` so standalone callers like `material/preview.ts` and `MODEL_MATERIAL_HELPERS_WGSL` remain 100% backwards-compatible).
   - Converted `mmNoise` (Hermite curve + vectorized 4-wide `mmvec4` / 2-wide `mmvec2` trilinear `mix` while keeping `floor(p)` / `fract(p)` spatial lattice coordinates in `f32`), `mmFbm`, `mmFbmBand` (with `0.002` conservative binary16 band padding), `modelWeatherStages`, `modelAccumulation`, `mmLuma`, `mmCavityAo`, `ModelWearState`, `modelWearState`, `modelRoughness`, and `modelSurfaceCore` to `mmf16`/`mmvec3` with Metal 3 `-ffast-math`-safe ordered finite guards (`mmSafeUnit`, `mmSafeRgb`) and zero bare `h`-suffix float literals.
2. **Model pass varying packing, macro surface & lit PBR shading (`model.wgsl.ts`):**
   - Packed `ModelVOut` inter-stage varyings `masks: mvec4`, `@interpolate(flat) up: mvec3`, and `@interpolate(flat) jitMul: mvec3` (`-20 bytes/vertex` in `f16` mode), while keeping `pos`, `camRelPos`, `normal`, `modelPos`, and `inst` strictly `f32`.
   - Converted `modelSurfaceMacro` and `modelRoughnessMacro` to `mmf16`/`mmvec3`.
   - Replaced all `x == x` NaN checks in `clampModelHdr` and `modelLit` with Metal 3 `-ffast-math`-safe ordered range checks, upgraded `sunColH` to hue-preserving `<= 64.0` scaling (`sunColScaled`) so extreme `1e6` star radiance stays warm without `f16` overflow, and moved glass Fresnel/scatter/beacon IBL, direct diffuse, and dual-lobe specular blending into `mf16`/`mvec3` (keeping half-vector `H`, `ndoth`, `log2`/`exp2`, and final `clampModelHdr` in `f32`).
   - Wired `buildModelShaderWgsl(undefined, true)` to pass `{ useF16: true, emitEnableDirective: false }` into `modelMaterialWgsl` so `enable f16;` appears exactly once at line 1.
3. **Token-fenced `f16 -> f32` runtime fallback (`pass.ts`):**
   - Wrapped `models` shader + pipeline compilation in `compileMain(useF16)` with automatic fallback to `compileMain(false)` if `shader-f16` compilation fails, fenced by `this.#initGen === gen && this.#device === device` so mid-flight `destroy()` never spawns an orphan fallback compile.

## Verification

- **Off-GPU checks (passed):**
  - `biome check` across all 8 modified `.ts` files: clean (`0` errors, `0` warnings, `0` fixes).
  - `@arcward/render:typecheck`: clean (`0` errors).
  - Targeted Node tests (`--project node --repeats 10`): `3/3` files (`material.test.ts`, `model.wgsl.test.ts`, `pass.test.ts`), `48/48` tests passed (`516 ms`).
  - `pnpm check --browser=none`: passed in `25 s` (`17/17` repo checks, `@arcward/render:lint` `1136` files, `@arcward/render:typecheck`, `@arcward/render:test:node`, `@arcward/web:test:node` `263/263` / `1503/1503`, `@arcward/web:build`).
- **Real Apple Metal 3 GPU verification (passed):**
  - Targeted `chromium-isolated` WebGPU browser tests (`material.browser.test.ts`, `pass.browser.test.ts`): **`2/2` files, `18/18` tests passed in `2.50 s`** (`0` uncaptured GPU errors, `f16=true`):
    - `material.browser.test.ts` (`4/4` in `67 ms`): `modelMaterialWgsl(0, 0, { useF16: true })` compiled with `0` errors and matched `f32` across all 8 roles x 4 conditions x 3 provinces (`maxDiff < 0.015`).
    - `pass.browser.test.ts` (`14/14` in `1346 ms`): `MODEL_SHADER_F16_WGSL` compiled with `0` errors and matched `f32` `ModelPass` across close (`5 m`) and distant macro (`120 m`) tiers (`meanDiff < 0.006`, `maxDiff < 0.04`); prepass equal-depth parity `eqMaxDiff=0.00e+0`; extreme `1e6` + `NaN`/`+Inf` star radiance 100% finite with warm hue preserved `<= 3.2`; Metal 3 `gpu.models` (`64` mixed PBR instances): **`1080p p50=0.7719 ms p95=0.7876 ms`**, **`1440p p50=1.2018 ms p95=1.2171 ms`**.
  - Full uncached `pnpm check` on merged `HEAD`: **`pnpm check passed on 35da1970a in 36 s`** (`17/17` repo checks `2.2 s`; `@arcward/render:lint` `1136` files `0` warnings; `@arcward/render:typecheck`; `@arcward/render:test:node`; `@arcward/web:typecheck`/`test:node`/`build`; `@arcward/render:test:browser` **`177 passed | 1 skipped (178)` / `528 passed | 1 skipped (529)` in `20.20 s`** on Apple Metal 3).
