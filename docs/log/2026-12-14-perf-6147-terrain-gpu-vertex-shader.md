# 2026-12-14 — Cut vertex/fragment GPU bottleneck in `gpu.terrain` + `gpu.prepass` (#6147)

## Problem & Metal 3 Baseline

On `origin/main@d7e8adff8` (`#6147`), TerrainPass (`gpu.terrain` + `gpu.prepass`) dominated total GPU frame time and failed to scale down with internal resolution between `macbook-coastal-high` (`2429x1518`, 3.69M px) and `macbook-coastal-low` (`1367x854`, 1.17M px, 3.16x fewer pixels):

- `macbook-coastal-high`: `gpu.terrain` `3.08 / 4.07 ms`, `gpu.prepass` `0.83 / 1.00 ms` (`3.91 ms`, `46.2%` of `gpuSum = 8.47 ms`).
- `macbook-coastal-low`: `gpu.terrain` `3.04 / 4.33 ms`, `gpu.prepass` `0.52 / 0.80 ms` (`3.56 ms`, `60.6%` of `gpuSum`).

Root causes:
1. **Vertex & micro-triangle tiler overload:** `TerrainPass` only used two mesh resolutions (`65x65` = `8,704` tris; `33x33` = `2,304` tris), with `COARSE_MESH_MIN_LEVEL_LOW = 3` and `COARSE_MESH_MIN_LEVEL_HIGH = 4`. Combined with CDLOD selection nearly matching high tile counts on `low`, level 2 tiles at `1367x854` rasterized micro-triangles (`2x2` helper-lane quad over-shading), and all far tiles (`level >= 4/5 .. 12`) rendered `2,304` triangles each in both prepass and color passes.
2. **Unscaled fragment shader cost on Low:** `quality === 'low'` still compiled and ran `TER_HAS_MAT_FOOTPRINT = 1` (5 material taps + 5 water checks + derivatives), `sampleSlopeSmoothC1` (4-tap cubic B-spline slope filter out to `1800 m`), `TER_HAS_TRIPLANAR = 1` on near steep buckets, `@group(3)` `fs` planar surface evaluation across `BUCKET_MID_*` (`228..374 m`), and full 24 km analytical `fsSurfacesFar` gradient noise.
3. **Vertex/varying overhead:** `computeTerrainVert` ran parent CDLOD morph `textureLoad`s whenever `morph > 0.0` (while fragments gated at `morph > 0.002`), and `VOut.rimState.w` interpolated constant `rimSlabDepthM` across every fragment.

## Changes

- `packages/render/src/terrain/shader-compose.ts`, `packages/render/src/terrain/pass.ts`: Extracted WGSL shader composition (`buildTerrainShaderWgsl`, `TERRAIN_SHADER_WGSL`, `TERRAIN_SHADER_F16_WGSL`, re-exported from `pass.ts`) to keep `pass.ts` well below its god-file cap (`3,572 <= 3,883` LOC).
- `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/terrain.wgsl`, `packages/render/src/terrain/prepass.wgsl`:
  - Added a 3rd mesh tier `farCoarse` (`buildTerrainCoarseIndices(TILE_QUADS, 4)`, `17x17` + skirts = `640` tris, `1,920` indices):
    - `low`: `65x65` for `level < 2`, `33x33` for `level 2..3`, `17x17` for `level >= 4`.
    - `high`: `65x65` for `level < 4`, `33x33` for `level 4`, `17x17` for `level >= 5`.
  - Generalized `sampleCoarseHeight` with `coarseStep` (`2` or `4`) and packed 3-tier `meshStep` / `parentStep` / `residentStep` bits in `tileInfo.w` (`parentLayer` masked to `0x007fffff`) so morph targets and ancestor fallbacks match coarse triangle edges across all 3 tiers without cracks.
  - Gated vertex parent height blending at `morph > 0.002` (matching `fs`/`fsPrepass`) and shrunk `VOut.rimState` from `vec4<f32>` to `vec3<f32>` by computing `rimSlabDepthM` inside `TER_HAS_RIM_FACE`.
- `packages/render/src/terrain/spec-constants.ts`, `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/terrain.wgsl`, `packages/render/src/terrain/surface-helpers.wgsl`:
  - Added specialization overrides `TER_HAS_SMOOTH_SLOPE` and `TER_LOW_QUALITY`.
  - On `quality === 'low'`, specialized `TER_HAS_MAT_FOOTPRINT: 0`, `TER_HAS_SMOOTH_SLOPE: 0`, `TER_HAS_TRIPLANAR: 0`, `TER_LOW_QUALITY: 1`, routed `BUCKET_MID_*` (`228..374 m`) to `fsSurfacesFar` (confining `@group(3)` planar taps to `< 228 m`), tightened procedural micro-detail/water-ripple/specular distance cutoffs, and replaced distant `fsSurfacesFar` noise gradients (`> 2.4 km` low / `> 9 km` high) with scalar value noise.
- `packages/render/src/terrain/mesh.test.ts`, `packages/render/src/terrain/pass-lifecycle.test.ts`: Added tests for stride-4 (`17x17`) index generation (`1,920` indices, exact grid alignment) and 3-tier LOD routing + `quality: 'low'` specialization constants.

## Checks

### Stage 1 (Off-GPU)
- `pnpm exec biome check packages/render/src/terrain/` — PASS (`59` files checked).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/` — PASS (`16/16` files, `135/135` tests in `1.19 s`).
- `CI=true pnpm install --prefer-offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` — pending right before Draft PR handoff.

### Stage 2 (Live Metal 3 `[chromium-slot]`)
- Pending `#6161` (`main-red`) clearance and coordinator `[chromium-slot]` grant for ABBA `macbook-coastal-high` + `macbook-coastal-low` GPU telemetry and full `pnpm check --strict`.
