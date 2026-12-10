# 2026-12-10 — M2/M3/M6 HDR Post-Process & Tonemapping Polish (`packages/render/src/post/`)

**Tool & Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`.
**Branch:** `antigravity/feat-render-post-polish`

## Summary

Polished the M2/M3/M6 HDR post-processing pipeline (`packages/render/src/post/`) with power-free gamma grading & finite HDR sanitization, exported `shader-f16` WGSL + `usingF16` getters, pass-level `prefers-reduced-motion` temporal grain freeze, explicit standalone output viewport/scissor enforcement, and tracked async specialized compute + render pipeline settling while preserving all exposure, bloom, ACES filmic grading, penumbra tint, and post-tone-map hook invariants:

1. **Power-Free Gamma Grade & Finite HDR Sanitization (`tonemap.wgsl`):**
   - Sanitized both `sceneTex` (`hdr`) and `bloomTex` (`bloom`) texels against `NaN`/`Inf`/negative values to finite `[0, 65504]` (`min(select(vec3<f32>(0.0), raw, raw >= vec3<f32>(0.0)), vec3<f32>(65504.0))`) before ACES filmic tone mapping and `f16` conversion.
   - Replaced the last `pow(max(c, vec3<f32>(1e-7)), invGamma)` call in `tonemap.wgsl` with power-free `exp2(log2(max(c, vec3<f32>(1e-7))) * invGamma)` (zero `pow()`, zero screen-space derivatives).
2. **Exported `shader-f16` WGSL & `usingF16` Getters (`bloom.ts`, `tonemap.ts`, `pass.ts`):**
   - Exported `BLOOM_F16_WGSL = buildBloomWgsl(true)` and `POST_TONEMAP_F16_WGSL = buildTonemapWgsl(true)` (reused directly during construction).
   - Exposed `usingF16` on `BloomPyramid`, `PostToneMapStage`, and `PostPass` (true when hardware `shader-f16` is active; reset to `false` on `destroy()`).
3. **Pass-Level `prefers-reduced-motion` Temporal Grain Freeze (`pass.ts`):**
   - Added `PostPassOptions { reducedMotion?: boolean }`, `constructor(opts)`, `createPostPass(opts)`, `pass.reducedMotion`, and `pass.setReducedMotion(reduced)`.
   - Locks `pack.grainSeed = 0` under `reducedMotion` without mutating user art dials, keeping dithering banding-free with an exact `0`-px diff across advancing frames / `frameIndex`.
4. **Explicit Standalone Output Viewport & Tracked Async Specialized Pipelines (`bloom.ts`, `tonemap.ts`, `pass.ts`):**
   - Tracked all in-flight `createComputePipelineAsync` (`BloomPyramid`) and `createRenderPipelineAsync` (`PostToneMapStage`) specialized compilations, exposing `pendingSpecializedPipelineCount` and `await waitForPendingPipelines()` across `BloomPyramid`, `PostToneMapStage`, and `PostPass` (cleared on `destroy()`).
   - Passed `outputWidth`/`outputHeight` into `TonemapEncodeOptions` and invoked 5-arg `applySharedColorViewport(pass, outputWidth, outputHeight, outputWidth, outputHeight)` on `PostToneMapStage`'s standalone `beginRenderPass` inside its nested `try / finally` view-cleanup block.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `wgsl`, `perf-now`, `test-hygiene`, `pr-quality-guards`).
- `biome check packages/render/src/post/`: **10 files, 0 issues**.
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/render` Node Vitest (`src/post/{exposure,bloom,tonemap,pass}.test.ts`, `src/frame/passes.test.ts`): **5/5 files, 52/52 PASS (`1.32 s`)**.
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/post/pass.browser.test.ts`): **1/1 file, 6/6 PASS (`683 ms`, `0` GPU validation errors; `usingF16 === true`, `await pass.waitForPendingPipelines()` settled `0` pending, `setReducedMotion(true)` exact byte-identical `0`-px diff across `frameIndex = 10 -> 47`, live temporal grain restored when disabled)**.
