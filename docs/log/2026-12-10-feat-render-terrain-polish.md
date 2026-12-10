# 2026-12-10 — M2/M3/M6 Core CDLOD Terrain Render Pass Polish (`packages/render/src/terrain/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-terrain-polish`
- **Scope:** Strictly `packages/render/src/terrain/**` + this log file (zero edits to `packages/core`, `packages/render/src/index.ts`, `__golden__/`, or any other pass).

## What Changed

1. **5-Arg `applySharedColorViewport` & Nested `try / finally` View Cleanup on `TerrainPass.encode()` (`pass.ts`):**
   - Wired 5-arg `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` inside `TerrainPass.encode()`'s standalone `beginRenderPass` nested `try / finally` block so dynamic resolution scaling (`targets.internalWidth < ctx.width`) restricts terrain viewport & scissor identically to every other render pass while falling back cleanly to `(ctx.width, ctx.height)`.
2. **Eliminated Per-Frame Allocation in `TerrainPass.prepass()` (`pass.ts`):**
   - Cached `#prepassFarVertexState` once during `init()` (and cleared it in `destroy()`) instead of spreading `{ ...this.#vertexState, entryPoint: 'vsPrepassFar' }` on every prepass frame.
3. **Standardized `usingF16`, Prebuilt Shader Constants & Race-Free `init()` F16 State (`pass.ts`):**
   - Exported `TERRAIN_HDR_CAP = 32`, `TERRAIN_SHADER_WGSL = buildTerrainShaderWgsl(false)`, and `TERRAIN_SHADER_F16_WGSL = buildTerrainShaderWgsl(true)`.
   - Added standardized `usingF16` getter aliasing `shaderF16Enabled` and moved `this.#useShaderF16 = useF16` after the `token !== this.#initToken` cancellation guard so overlapping/failed `init()` calls never leave stale `f16` telemetry.
4. **Finite Hue-Preserving HDR Output Clamp (`TERRAIN_HDR_CAP = 32.0`) (`terrain.wgsl`):**
   - Added `TERRAIN_HDR_CAP = 32.0` sanitization right before returning from `fs` so `NaN` / `+Inf` radiance never poisons `rgba16float` Bloom / ACES while keeping all normal terrain radiance (`0 <= peak <= 32.0`) bit-identical to golden frames.
5. **100% `pow()`-Free Composed Terrain Shaders (`terrain.wgsl`, `terrain-material.wgsl`, `pass.ts`):**
   - Replaced `pow(ndoth, shininess)` (`terrain.wgsl`) with `exp2(log2(ndoth) * shininess)` (guarded by `ndoth > 1e-4`), `pow(1.0 - rUp, 2.2)` with `select(0.0, exp2(log2(max(omr, 1e-7)) * 2.2), omr > 0.0)`, `pow(max(wetRamp, 0.0), 0.75)` (`pass.ts`) with exact algebraic `sqrt(safeWetRamp * sqrt(safeWetRamp))`, and `pow(u.xyz, p)` (`terrain-material.wgsl`) with `select(vec3<f32>(0.0), exp2(log2(max(u, vec3<f32>(1e-7))) * p), u > vec3<f32>(0.0)) + vec3<f32>(1e-5)`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/terrain/`: **49 files, 0 errors**
- `tsc --noEmit` (`@arcward/render`): **0 errors**
- `@arcward/render` Node Vitest (`src/terrain/`): **13/13 files, 103/103 PASS** (WASM select `norm=0.041–0.220 ms`, synthetic `norm=0.339–0.431 ms`, cache bake `0.150 ms`).
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated` across `pass`, `surfaces-wiring`, `ocean-seam`, `oneill-native`, `water-glint`, `queue`): **6/6 files, 30/30 PASS (`11.68 s`, `0` GPU errors)**:
  - **`terrain golden`: `0 of 9216 pixels differ` (bit-identical!)**
  - `great-ring seam vs far`: `2 of 9216 pixels differ`
  - `surfaces-wiring`: `usingF16 = true`, `waitForPendingPipelines() -> 0`, `popErrorScope() === null`
  - `fly path 2 m -> 50 km -> 2 m`: `uploaded=379, resident=256/256, tiles/s=126.1, meanReqToVis=206.1 ms`
