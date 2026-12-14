# 2026-12-14 — Cut vertex/fragment GPU bottleneck in `gpu.terrain` + `gpu.prepass` (#6147)

## Problem & Metal 3 Baseline

On `origin/main` (`#6147`), TerrainPass (`gpu.terrain` + `gpu.prepass`) dominated total GPU frame time (`macbook-coastal-high`: `3.91 ms` / `46.2%` of `gpuSum`; `macbook-coastal-low`: `3.56 ms` / `60.6%` of `gpuSum`) and failed to scale with `low` resolution (`1367x854` vs `2429x1518`).

Root causes:
1. **Vertex & far-tile overload:** `TerrainPass` only had two mesh tiers (`65x65` = `8,704` tris; `33x33` = `2,304` tris) with `COARSE_MESH_MIN_LEVEL_LOW = 3` and `COARSE_MESH_MIN_LEVEL_HIGH = 4`, keeping `level 2` at `65x65` on `low` and `level >= 4/5..12` at `2,304` tris everywhere.
2. **Unscaled fragment shading on Low & over-distant analytical gradients:** `quality === 'low'` still ran `TER_HAS_MAT_FOOTPRINT = 1` (5 material taps + footprint derivatives), `sampleSlopeSmoothC1` (4-tap cubic spline filter out to `1,800 m`), `TER_HAS_TRIPLANAR = 1` on steep near buckets, and `TER_HAS_GEOLOGY` on mid-field (`228..374 m`), while `fsSurfacesFar` and `applyFarForestCanopyCore` ran full `surfaceNoiseGradH` analytical derivatives out to `16–18 km` (sub-pixel beyond ~5 km) and `sampleSlopeSmoothC1` stayed enabled on `BUCKET_RING_NEAR_*` and `BUCKET_MID_*` (`164..374 m`).
3. **Vertex/varying overhead:** `computeTerrainVert` ran parent CDLOD morph `textureLoad`s at `morph > 0.0` (while fragments gated at `morph > 0.002`), and `VOut.rimState.w` interpolated constant `rimSlabDepthM`.

## Changes

- `packages/render/src/terrain/shader-compose.ts`, `packages/render/src/terrain/pass.ts`: Extracted WGSL shader composition (`buildTerrainShaderWgsl`, `TERRAIN_SHADER_WGSL`, `TERRAIN_SHADER_F16_WGSL`, re-exported from `pass.ts`) to keep `pass.ts` below its god-file cap (`3,529 <= 3,883` LOC).
- `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/terrain.wgsl`, `packages/render/src/terrain/prepass.wgsl`:
  - Added 3rd mesh tier `farCoarse` (`buildTerrainCoarseIndices(TILE_QUADS, 4)`, `17x17` + skirts = `640` tris / `1,920` indices): `low` (`65x65` `< 3`, `33x33` `3`, `17x17` `>= 4`), `high` (`65x65` `< 4`, `33x33` `4`, `17x17` `>= 5`) — keeping `level 2` at `65x65` on `low` so close cataract/cliff silhouettes stay intact (`waterfalls-128x72.json`: `0.92% < 2.0%` pixel diff).
  - Added compile-time static `sampleFarCoarseHeight` (`step = 4`) alongside `sampleCoarseHeight` (`step = 2`) with 3-tier `meshStep`/`parentStep`/`residentStep` bits in `tileInfo.w` (`parentLayer` masked to `0x007fffff`) so morph targets and ancestor fallbacks match coarse triangle edges cleanly with zero runtime division overhead.
  - Gated vertex parent morph blending at `morph > 0.002` and slimmed `VOut.rimState` from `vec4<f32>` to `vec3<f32>` (computing `rimSlabDepthM` inside `if (TER_HAS_RIM_FACE)`).
- `packages/render/src/terrain/spec-constants.ts`, `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/terrain.wgsl`, `packages/render/src/terrain/surface-helpers.wgsl`, `packages/render/src/terrain/terrain-material.wgsl`:
  - Added specialization overrides `TER_HAS_SMOOTH_SLOPE` and `TER_LOW_QUALITY`.
  - Specialized `TER_HAS_SMOOTH_SLOPE: 0` past `164 m` (`ring`, `mid`, `far`) on `high` and everywhere on `low`.
  - On `quality === 'low'`, set `TER_HAS_MAT_FOOTPRINT: 0`, `TER_HAS_SMOOTH_SLOPE: 0`, `TER_HAS_TRIPLANAR: 0`, `TER_LOW_QUALITY: 1`, disabled `TER_HAS_GEOLOGY` on `BUCKET_MID_*` (`228..374 m`), tightened procedural micro-detail/water-ripple/specular cutoffs, and restricted `fsSurfacesFar` noise gradients to `< 1.2 km` (using `surfaceNoiseValH` beyond).
  - On `high`, tightened `fsSurfacesFar` gradient cutoff (`16 km -> 4.8 km`) and `applyFarForestCanopyCore` crown-bump derivative fade (`18 km -> 6 km`).
- `packages/render/src/terrain/mesh.test.ts`, `packages/render/src/terrain/pass-lifecycle.test.ts`: Added tests for stride-4 (`17x17`) index generation (`1,920` indices) and 3-tier LOD routing + specialization constants.

## Benchmarks (Apple M3 Max Metal 3, `--preset macbook --duration 6`)

`origin/main` (`A2` at `3ff4666ce`, `A3` at `ede57d626`) vs final PR code (`B6`):

| Scene | Metric | `A2` (`main`) | `A3` (`main`) | `main` mean | PR (`B6`) | Delta vs `main` mean |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-coastal-high` (`2429x1518`) | `gpu.terrain` p50 / p95 | `3.55 / 4.62` | `3.88 / 4.79` | **`3.72 / 4.71`** | **`2.67 / 3.17`** | **`-28.2% / -32.7%`** |
| `macbook-coastal-high` (`2429x1518`) | `gpu.prepass` p50 / p95 | `0.83 / 1.09` | `0.85 / 1.21` | **`0.84 / 1.15`** | **`0.61 / 0.98`** | **`-27.4% / -14.8%`** |
| `macbook-coastal-high` (`2429x1518`) | `gpu.frame` p50 / p95 | `7.56 / 9.44` | `8.14 / 9.76` | **`7.85 / 9.60`** | **`5.55 / 7.94`** | **`-29.3% / -17.3%`** |
| `macbook-coastal-low` (`1367x854`) | `gpu.terrain` p50 / p95 | `2.10 / 4.51` | `3.26 / 4.74` | **`2.68 / 4.63`** | **`2.44 / 3.71`** | **`-9.0% / -19.9%`** (`gpu.resolve` `1.21` vs `0.73–0.84`) |
| `macbook-coastal-low` (`1367x854`) | `gpu.prepass` p50 / p95 | `0.51 / 1.01` | `0.84 / 0.99` | **`0.68 / 1.00`** | **`0.67 / 0.83`** | **`-1.5% / -17.0%`** |
| `macbook-coastal-low` (`1367x854`) | `gpu.frame` p50 / p95 | `4.58 / 8.99` | `7.16 / 9.12` | **`5.87 / 9.06`** | **`6.26 / 8.20`** | `p95 -9.5%` |

Combined `gpu.terrain + gpu.prepass` on `macbook-coastal-high`: `4.56 / 5.86 ms -> 3.28 / 4.15 ms` (**`-28.1% / -29.2%`**); on `macbook-coastal-low`: `3.36 / 5.63 ms -> 3.11 / 4.54 ms` (and `-24.3% / -20.8%` vs clock-matched `A3` `4.10 / 5.73 ms`).

## Checks

- `pnpm exec biome check --write packages/render/src/terrain/` — PASS (`59` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/` — PASS (`16/16` files, `135/135` tests in `1.20 s`).
- Stage 2 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) — run on final commit head below.
