# 2026-12-09: Terrain Geology Specialization & Prepass Early-Z on Apple Metal 3 (`#2521`)

- **Author:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-2521-terrain-geology-f16-and-lod-gate-metal3` (`Refs #736, #2280, #2521`)
- **Hardware / Driver:** Apple Silicon GPU (`vendor: "apple"`, `arch: "metal-3"`, `realF16: true`, `hasTs: true`, `hasBc: true`) via Playwright headless Chromium (`--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`).

## Summary of Changes

1. **Per-tile material/slope/wetness/canopy metadata (`packages/render/src/terrain/cache.ts`):**
   - Added `TILE_LAYER_FLAG_SLOPE_20`, `TILE_LAYER_FLAG_SLOPE_28`, `TILE_LAYER_FLAG_WET`, `TILE_LAYER_FLAG_WATER`, `TILE_LAYER_FLAG_SNOW_MAT`, `TILE_LAYER_FLAG_CANOPY` and `computeTileLayerMetaFlags(...)`.
   - Tracked `#layerMetaFlags` (`Uint8Array`), `#layerMaxH` (`Float32Array`), and `#snowPaletteMask` across `setMaterialPalette`, `reconfigure`, and `uploadLayer` with O(1) accessors `layerMetaFlags(layer)` and `layerMaxH(layer)`.
2. **Unified shader specialization & ALU/DCE reductions (`packages/render/src/terrain/terrain-material.wgsl`, `packages/render/src/terrain/terrain.wgsl`):**
   - Added WGSL pipeline override constants: `TER_HAS_WET`, `TER_HAS_TRIPLANAR`, `TER_HAS_GEOLOGY`, `TER_HAS_FINE`, `TER_MAX_2_LAYERS`, `TER_HAS_NORMAL_ROUGHNESS`, and `TER_HAS_WINDOW_CUTOUT`.
   - Set `TER_HAS_FINE = false` for `mid` tiles `[261, 530)` in the unified `evaluateTerrainSurfaceGrad` path so WGSL DCE removes fine texture fetches, near-patch noise, triplanar, and GTAO without duplicating surface logic.
   - Hoisted `surfaceHash4` two-lane coordinates (`hx`/`hy`), range-reduced `surfaceStrataTint` with `fract` + Chebyshev `s1..s9`/`c1..c9` trig, scalarized `applyCliffGeology` `bedWarpX` + `fract` trig + `d < 1400.0` fine gate, unrolled top-2 active slots in `evaluateTerrainSurfacePrepassGrad`, and gated `TER_HAS_WINDOW_CUTOUT` (`bands > 1`) across fragment stages to unlock Early-Z on prepass & color passes for non-Option-B tiles.
3. **Zero-alloc bucket dispatch & lazy pipeline cache (`packages/render/src/terrain/pass.ts`):**
   - Replaced fixed `#spec*` pipeline arrays with `#initToken`-fenced lazy `Map<number, GPURenderPipeline>` caches and compact specialization builders.
   - Added zero-allocation 8-bucket tile partitioning (`< 226`, `[226, 261)`, `[261, 530)`, `>= 530` x flat/steep) with parent morph metadata merge and `drawCoalesced` dispatch, plus `TER_HAS_WET`/`TER_HAS_GEOLOGY`/`TER_HAS_NORMAL_ROUGHNESS` fast paths in `evaluateTerrainSurfaceFar`.
4. **Unit & contract tests (`packages/render/src/terrain/pass-lifecycle.test.ts`):**
   - Updated specialization-pipeline tests and added tests for `computeTileLayerMetaFlags`, Chebyshev trig accuracy (`< 1e-12`), `TER_HAS_FINE = 0` on mid tiles, and `TER_HAS_WINDOW_CUTOUT` on Option B rings.

## Abandoned Approaches (Kept Out of Production)

- **Compact loop / `hash16` variants (`C5_compact_loops`):** caused worse register pressure / stalls on Metal 3.
- **Duplicate `evaluateTerrainSurfaceMid` (`R6_mid`):** drifted from `evaluateTerrainSurfaceGrad` (~21k pixels `> 1e-3` difference) vs unified `TER_HAS_FINE = 0` which stayed `>= 99.998% <= 1e-3`.
- **Strata/geology `rgba16f`/`rgba32f` LUT (`R7C`):** added VRAM overhead and only achieved `99.94%..99.96%` parity vs `origin/main`; omitted in favor of Chebyshev trig (`0` extra VRAM).

## Measured Metal 3 ABBA & Parity (`HEAD` vs `origin/main`)

Measured via `verify-terrain-geology-final.mjs` (both pipelines on the same WebGPU device, `err = null`):

### `F16_ENABLED` (`realF16: true, forceF32: false`)

| Scene | Color (`p10` `ref -> head`) | Color Parity (`<= 1e-3`, `max`, `NaNs`) | Prepass (`p10` `ref -> head`) | Prepass Parity |
| --- | --- | --- | --- | --- |
| `into_ground_1440p` | `3.3409ms -> 3.0771ms` (`-7.90% p10`, `-4.1% p50`) | `99.9981%`, `max=0.00423`, `nans=0` | `0.9078ms -> 0.8535ms` (`-5.99% p10`) | `maxB=1, gt1=0` |
| `coastal_1440p` | `2.5708ms -> 2.4633ms` (`-4.18% p10`, `-3.4% p50`) | `99.9986%`, `max=0.00806`, `nans=0` | `0.6922ms -> 0.6839ms` (`-1.19% p10`) | `maxB=1, gt1=0` |
| `bare_land_1440p` | `1.7866ms -> 1.5930ms` (`-10.84% p10`, `-13.4% p50`) | `99.9995%`, `max=0.00586`, `nans=0` | `0.5189ms -> 0.5106ms` (`-1.61% p10`) | `maxB=0, gt1=0` |
| `cliff_snow_1440p` | `2.0178ms -> 1.9006ms` (`-5.81% p10`, `-2.6% p50`) | `99.9999%`, `max=0.00639`, `nans=0` | `0.5715ms -> 0.5854ms` (`+2.43% p10`) | `maxB=0, gt1=0` |
| `flying_high_1440p` | `1.4484ms -> 1.4201ms` (`-1.95% p10`, `+5.8% p50`) | `99.9999%`, `max=0.00146`, `nans=0` | `0.4912ms -> 0.4893ms` (`-0.38% p10`) | `maxB=0, gt1=0` |
| `laptop_1080p_low` | `2.0790ms -> 1.8778ms` (`-9.68% p10`, `-4.9% p50`) | `99.9981%`, `max=0.00504`, `nans=0` | `0.5927ms -> 0.5532ms` (`-6.66% p10`) | `maxB=1, gt1=0` |

### `PURE_F32_FALLBACK` (`forceF32: true`)

- `into_ground_1440p`: Color `100.0000% <= 1e-3` (`max=0.00049, nans=0`), Prepass `maxB=1, gt1=0`
- `coastal_1440p`: Color `100.0000% <= 1e-3` (`max=0.00049, nans=0`), Prepass `maxB=1, gt1=0`
- `bare_land_1440p`: Color `100.0000% <= 1e-3` (`max=0.00049, nans=0`), Prepass `maxB=0, gt1=0`

## Verification Run Log

- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts src/terrain/water-glint.browser.test.ts src/terrain/ocean-seam.browser.test.ts src/terrain/oneill-native.browser.test.ts src/terrain/queue.browser.test.ts src/terrain/materials/materials.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `8/8` files, `33/33` tests passed in `14.91s`.
- `pnpm exec biome check packages/render/src/terrain/`: passed.
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: passed.
- `node tools/check/src/cli.ts`: passed (`16/16`).
- `pnpm --filter @arcward/web build`: passed.
