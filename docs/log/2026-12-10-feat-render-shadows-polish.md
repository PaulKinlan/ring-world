# 2026-12-10 — M2/M3/M6 Cascaded, Heightfield & Contact Shadow Polish (`packages/render/src/shadows/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-shadows-polish`
- **Scope:** Strictly `packages/render/src/shadows/**` + this log file (zero edits to `packages/core`, `packages/render/src/index.ts`, `__golden__/`, or any other pass).

## What Changed

1. **Heightfield Shadow `shader-f16` Visibility Acceleration & Telemetry (`heightfield-march.wgsl`, `heightfield.ts`, `pass.ts`):**
   - Added `alias hf = f32;` to `heightfield-march.wgsl` and computed `[0, 1]` visibility accumulation (`full`, `far`, `v`, Hermite smoothstep, and coarse `beyondVis` composition) in `hf` (`f16` when `shader-f16` is supported, `f32` fallback), keeping all world coordinates, texel coordinates, ray heights, sun vectors, and `rgba16float` umbra/penumbra height ceilings strictly `f32`.
   - Exported `buildHeightfieldMarchWgsl(useShaderF16 = false)`, `HEIGHTFIELD_MARCH_WGSL`, and `HEIGHTFIELD_MARCH_F16_WGSL` from `heightfield.ts`.
   - Gated `HeightfieldPart.init()` on `device.features?.has('shader-f16')` and exposed `usingF16` on both `HeightfieldPart` and `ShadowsPass` (reset cleanly in `init()` and `destroy()`).
2. **Contact Shadow Full Modernization (`contact.wgsl`, `contact.ts`, `contact-pass.ts`):**
   - Exported `CONTACT_SHADER_WGSL` and `CONTACT_SHADER_F16_WGSL`, and exposed `usingF16` on both `ContactShadowPass` and `ContactShadowsRenderPass` (reset in `init()` and `destroy()`).
   - Added `override CS_REDUCED_MOTION: bool = false;` to `contact.wgsl`, freezing temporal interleaved gradient noise jitter (`frame.time.z -> 0.0`) with zero uniform growth and zero runtime overhead when disabled.
   - Added `ContactShadowPassOptions` / `ContactShadowsRenderPassOptions` (`{ reducedMotion?: boolean }`) and `reducedMotion` / `setReducedMotion(enabled)` to `ContactShadowPass`, `ContactShadowsRenderPass`, and `createContactShadowsRenderPass(options?)`. When `reducedMotion` is enabled, Frame 1 lazily compiles a dedicated reduced-motion sync pipeline so even Frame 1 freezes bit-identically, while specializing `CS_HAS_NR` / `CS_SAME_DIMS` / `CS_REDUCED_MOTION` asynchronously without altering default (`reducedMotion = false`) specialization constants.
   - Tracked all in-flight `createComputePipelineAsync` specializations in `#specPromises` and exposed `pendingSpecializedPipelineCount` + `waitForPendingPipelines()` on both `ContactShadowPass` and `ContactShadowsRenderPass` (cleared cleanly on settle and `destroy()`).
3. **Cascaded Shadow Map Stationary `reducedMotion` Temporal Lock (`cascade-part.ts`, `pass.ts`):**
   - Added `reducedMotion?: boolean` to `CascadePartOptions` and `reducedMotion` / `setReducedMotion(enabled)` on `CascadeShadowPart` and `ShadowsPass`.
   - When `reducedMotion` is enabled and camera, star direction, and caster count are unchanged, stationary far cascades (`i >= 2`) remain locked without periodic `maxAge` re-raster churn; any camera, star, or caster change invalidates immediately.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS** (including `wgsl`, `exports`, `determinism`, `pr-quality-guards`, `test-hygiene`).
- `biome check packages/render/src/shadows/`: **34 files checked, 0 errors**.
- `tsc --noEmit` (`@arcward/render`): **0 errors**.
- `@arcward/render` Node Vitest (`src/shadows/`): **9/9 files, 84/84 PASS (`2.38 s`)**, including WASM SIMD cascades/culling (`cascades=0.498 us`, `spheres1k=5.06 us`, `aabbs1k=11.32 us`).
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated` across `contact`, `heightfield`, `cascade-part`, `pass`, `lit-wiring`): **5/5 files, 23/23 PASS (`3.41 s`, `0` GPU validation errors)**:
  - `HeightfieldPart`: `248/248` texels within `0.013` of the TypeScript mirror, exact shadow edge match at texel `117`, `usingF16 = true` on Apple Metal 3 (resets to `false` on `destroy()`).
  - `ContactShadowPass`: `usingF16 = true` on Apple Metal 3, `waitForPendingPipelines()` settles `pendingSpecializedPipelineCount` to `0`, and `reducedMotion: true` yields an **exact `0`-byte diff** across advancing `frame.time.z` (`0 -> 37`).
