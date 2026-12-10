# 2026-12-10 — M3 Forest Canopy & Foliage Subsurface/Sunlit Polish (`packages/render/src/trees/`)

**Tool & Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`.
**Branch:** `antigravity/feat-render-trees-canopy-polish`

## Summary

Polished the M3 forest canopy & impostor renderer (`packages/render/src/trees/`) with hardware `shader-f16` lighting, power-free star-tinted upper-crown rim illumination & ground bounce, hue-preserving HDR headroom clamping, `prefers-reduced-motion` wind freeze, and dynamic-resolution / throw-safe standalone render pass hygiene while preserving all existing golden, LOD, shadow-caster, and impostor invariants:

1. **Hardware `shader-f16` + Power-Free Star-Tinted Crown Rim & Hue-Safe HDR Cap (`packages/render/src/trees/lighting.ts`, `pass.ts`):**
   - Exported `TREE_HDR_CAP = 3.2`, `TREE_F32_ALIASES_WGSL`, `TREE_F16_ALIASES_WGSL`, `buildTreeMeshShaderWgsl(useF16)`, `buildTreeImpostorShaderWgsl(useF16)`, `TREE_MESH_SHADER_F16_WGSL`, and `TREE_IMPOSTOR_SHADER_F16_WGSL`.
   - Upgraded `shadeTreeLit` to native `tf16`/`tvec3` (`f16` on `shader-f16` adapters, `f32` fallback) with star-tinted `groundFill` (`sunWarmth`) and a power-free sunlit upper-crown rim highlight (`crownRim`/`rimAdd`, strictly `0` at night, in shadow, and on bark; zero `pow()` or screen-space derivatives; strictly ordered `smoothstep(0.02, 0.75, ...)`).
   - Wrapped all lit return paths (ambient-only, bark direct, and `shadeFoliage` backlit canopy) in hue-preserving `treeHdrClamp(rgb)` (`<= 3.2`).
   - Automatically selects `f16` mesh & impostor pipelines in `TreePass.init()` when `device.features.has('shader-f16')`, exposing `pass.usingF16` (reset to `false` on `destroy()`).
2. **Pass-Level `prefers-reduced-motion` Foliage Wind Freeze (`packages/render/src/trees/pass.ts`):**
   - Added `reducedMotion?: boolean` to `TreePassOptions`, `pass.reducedMotion` getter, and `pass.setReducedMotion(reduced)`.
   - Freezes `curWindTime = 0` and `curWindStrength = 0` in both `#writeTreeParams()` and `#syncForShadow()` without overwriting `windStrength`, delivering an exact `0`-pixel freeze across advancing simulation time and cleanly restoring `windStrength` when re-enabled.
3. **Standalone Dynamic-Resolution Viewport & Throw-Safe Attachment Cleanup (`packages/render/src/trees/pass.ts`):**
   - Unified both coalesced (`sharedColorPass`) and standalone `beginRenderPass(desc)` paths onto 5-arg `applySharedColorViewport(rp, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)`.
   - Wrapped `beginRenderPass(desc)` in nested `try / finally` so `#color.view`, `#depth.view`, and `#depthReadOnly.view` are cleared even if `beginRenderPass` throws.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `pr-quality-guards`, `wgsl`, `perf-now`, `test-hygiene`).
- `biome check packages/render/src/trees/`: **23 files, 0 issues**.
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/render` Node Vitest (`src/trees/{bands,meshes,impostors,shadow-caster,residency,lifecycle,wasm}.test.ts`, `src/frame/passes.test.ts`): **8/8 files, 54/54 PASS (`1.47 s`)** (`packPlantTile(4096) = 0.0813 ms`, `interleaveTreeVertices(4096) = 0.0250 ms`, `selectPlantTilesInto(3000m) = 0.0684 ms`, `factor = 1.00`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/trees/pass.browser.test.ts`): **1/1 file, 11/11 PASS (`1,291 ms`, `0` GPU validation errors)**:
  - `trees-mesh.f16` & `trees-impostor.f16` compiled cleanly on real Apple Metal 3 `shader-f16` (`pass.usingF16 === true`).
  - `warm encode CPU max = 0.110 ms` (budget `3.0 ms`, `27x` under budget).
  - `setReducedMotion(true)` with `windStrength = 2.5` produced exact byte-identical `0`-pixel diff across `timeS = 0 -> 2.1 s`.
