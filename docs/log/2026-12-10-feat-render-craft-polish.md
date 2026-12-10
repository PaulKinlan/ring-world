# 2026-12-10 — M2/M6 Player Craft & Glider Render Polish (`?flags=craft`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-render-craft-polish`
- **Scope:** Strictly inside `packages/render/src/craft/**` + this log file (zero edits to `packages/core`, `packages/sim`, `apps/`, `particles.ts`/`wasm/`, or `pnpm-lock.yaml`).

## What changed

1. **Hardware `shader-f16`, power-free metallic catchlights, star-tinted canopy rim & hue-safe HDR headroom (`packages/render/src/craft/craft.wgsl`):**
   - Converted `shadeCraftMetal` to native `cf16`/`cvec3` (`f16` when `shader-f16` is supported, `f32` fallback) while keeping all UV, SDF, roll, clip, and perspective math in `f32`.
   - Replaced both legacy `pow()` calls (`pow(omv, 2.6)` and `pow(ndoth, shininess)`) with power-free multi-lobe Blinn-Phong metallic catchlights (`s2..s64` blended by roughness) and grazing wrap rim — **zero `pow()` calls and zero derivatives** across the entire shader.
   - Added star-tinted specular edge glints (`starLipGlint` / `starCanopyGlint`) to both the flycycle windscreen lip and ship mitered canopy glass rim.
   - Added hue-preserving HDR headroom clamping (`hdrClampCraft`, `CRAFT_HDR_CAP = 2.6`) on both `fsFrame` and `fsTrail`.
2. **`shader-f16` telemetry, pass-level `reducedMotion` freeze, & async pipeline settling (`packages/render/src/craft/pass.ts`):**
   - Exported `buildCraftShaderWgsl(useF16)`, `CRAFT_SHADER_F16_WGSL`, `CRAFT_HDR_CAP`, and `CraftPassOptions` (`{ reducedMotion?: boolean }`).
   - Automatically selects `shader-f16` in `init()` and exposes `usingF16` (reset on `destroy()`), `reducedMotion`, and `setReducedMotion(reduced)` (freezing shader `phaseS` uniform `outUniforms[11] = 0` with zero per-frame allocations).
   - Tracked in-flight specialized `createRenderPipelineAsync` compilations across both `#framePipelineFor` and `#trailPipelineFor` in `#pendingSpecPromises`, exposing `pendingSpecializedPipelineCount` and `async waitForPendingPipelines()` (woken cleanly on `destroy()`).
3. **Tests (`packages/render/src/craft/craft.test.ts`, `packages/render/src/craft/pass.browser.test.ts`):**
   - Updated WGSL assertions to verify zero `pow()` and zero derivatives across both `f32` and `f16` shader variants, plus `CRAFT_HDR_CAP`, `usingF16` lifecycle, exact `0`-byte `reducedMotion` uniform freeze across `+600 s`, and `waitForPendingPipelines()` across resolve and mid-flight `destroy()`.
   - Added real Apple Metal 3 WebGPU assertions for exact `0`-pixel `reducedMotion` freeze across `+60 s`, `waitForPendingPipelines()`, `usingF16` telemetry logging, and `isSoftwareWebGpuAdapter`-guarded budget.

## Verification & measurements

- `pnpm exec biome check packages/render/src/craft/`: **13 files checked, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS** (including `wgsl`, `perf-now`, `pr-quality-guards`)
- Node Vitest (`src/craft/{craft,lookahead,wasm,wiring}.test.ts`, `src/frame/passes.test.ts`): **5/5 files, 26/26 PASS (`1.09 s`; lookahead `4.33 us/frame`, WASM particles `0.68 us/frame`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/craft/pass.browser.test.ts`): **3/3 PASS (`683 ms`, `0` GPU validation errors, `f16=true`, `sw=false`, worst-case 60-instance frame encode `best=0.0350 ms normalised=0.0350 ms`, exact `0`-px `reducedMotion` freeze over `+60 s`, `pendingSpecializedPipelineCount=0`)**
