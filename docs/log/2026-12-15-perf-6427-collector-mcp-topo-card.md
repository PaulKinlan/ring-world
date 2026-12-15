# 2026-12-15 — Single-pass `groundAndWaterAt` and slope early-exit in `sampleLocalGridFast` / `render_topo_card` (`#6427`)

- **Issue:** `#6427` (`Closes #6427`, Refs `#5376`)
- **Contributor:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/perf-6427-collector-mcp-topo-card`

## Root Cause

Profiling `apps/collector/src/mcp/{local-grid,topo-card}.ts` across ocean and land/river/ridge biomes showed:
1. **Double terrain + carve evaluation per dry/river cell (`local-grid.ts`):** `sampleLocalGridFast` evaluated `ground.heightAt(cellTs0, cellS, cellU)`, then `surfaceCodeFast` immediately called `createWater(ctx).waterAt(cellTs0, cellS, cellU)` (`groundAndWaterAt`), re-evaluating 12-octave FBM/ridged terrain + `carvePoint` at the exact same `(ts0, s, u)` because `groundAndWaterAt`, `emptyWaterInfo`, and `WaterInfo` were not yet re-exported from `@arcward/worldgen`'s public barrel.
2. **Redundant 1 m central-difference slope probes:** `surfaceCodeFast` only skipped 4-point 1 m slope probes when `h >= 700` below snowline and only skipped `dhdu` probes for `absDhds >= SLOPE_ROCK_CUTOFF` when `h < 650` (`MIN_SNOWLINE_M`), missing the `650 <= h < snowLineM` sub-snowline band. Meanwhile `renderTopoCard` (`topdown`, `17x17`) ran 1 m central-difference slope probes (`4x` extra `heightAt` evaluations per dry cell) instead of reusing the already-computed `heightsBuf` grid-neighbor central-difference `slopeTan`.

## Changes

- **`packages/worldgen/src/{terrain/public,water/index,water/public}.ts`:**
  - Re-exported `groundAndWaterAt`, `classifyMaterialAtSnowLine`, `snowLineForUAbs`, `emptyWaterInfo`, and `type WaterInfo` via `@arcward/worldgen`'s public barrel (`exports-cli` clean, `0` runtime logic changes).
- **`apps/collector/src/mcp/{local-grid,topo-card}.ts`:**
  - Verified canonical `Ground` parity once at `originPos` (`Object.is(originHeightM, directH)`) so canonical `ring-v1` evaluations run single-pass `groundAndWaterAt(ctx, cellTs0, cellS, cellU, cellWaterInfo)` per cell (preserving `ground.heightAt` + `water.waterAt` fallback when a custom `Ground` override is supplied).
  - Precomputed `snowLineM = snowLineForUAbs(uAbs)` once per dry cell, checked `classifyMaterialAtSnowLine(ctx, h, 0, snowLineM) === classifyMaterialAtSnowLine(ctx, h, SLOPE_SNOW_MAX, snowLineM)`, and widened the `absDhds >= SLOPE_ROCK_CUTOFF` early-exit to `h < snowLineM` (`0-ULP` bit-exact with `@arcward/sim`).
  - Added `sampleLocalGridForTopoCard` for `renderTopoCard` (`topdown`) to reuse Pass-2 grid-neighbor `slopeTan` on slope-dependent dry land cells instead of running `4x` 1 m `heightAt(s+-1, u+-1)` probes per cell.
- **`apps/collector/src/mcp/local-grid.test.ts` & `apps/collector/src/mcp-worldgen.bench.ts`:**
  - Added `0-ULP` parity tests covering inland grassland, river valleys (`groundAndWaterAt` river water), high-altitude rock/snowline (`>= 700 m`), and custom `Ground` override fallback, plus `renderTopoCard` river topdown coverage and `land/river` benchmark cases.

## Measurements

### Native Vite SSR Biome Breakdown (`amber-hollow`, `before` vs `after`)

| Biome (`ts0`, `u`) | `sampleLocalGridFast` (`7x7`) | `renderTopoCard` (`17x17` `topdown`, `R=600 m`) |
| --- | --- | --- |
| `bench-sea` (`12, 120`, `h=-126.6 m`) | `0.045 -> 0.040 ms` | `0.564 -> 0.602 ms` |
| `grassland` (`119, 2250`, `h=32.1 m`) | `0.164 -> 0.139 ms` (`1.18x`) | `0.640 -> 0.467 ms` (`1.37x`) |
| `coast-sand` (`62101, -1000`, `h=12.8 m`) | `0.121 -> 0.080 ms` (`1.51x`) | `0.619 -> 0.450 ms` (`1.38x`) |
| `river` (`176103, 1250`, `h=18.9 m`) | `0.154 -> 0.119 ms` (`1.29x`) | **`1.425 -> 0.698 ms` (`2.04x`)** |
| `high-rock` (`398344, 1250`, `h=737.6 m`) | `0.110 -> 0.082 ms` (`1.34x`) | **`1.220 -> 0.597 ms` (`2.04x`)** |

### `workerd` Pure-TS Benchmark (`pnpm --filter @arcward/collector exec vitest bench --run src/mcp-worldgen.bench.ts`)

- `wasmCompiledCount = 0`, `blockedWasmAttempts = 14`
- `sample_local_grid (7x7 pure-TS height/water)` (legacy `gridSize: 7` ocean case): `p50=2.526 ms`, `p75=2.952 ms`, `p99=3.016 ms` (`377/s`, `3.3x` headroom below 10 ms)
- `sample_local_grid land/river (7x7 pure-TS)`: `p50=0.958 ms`, `p75=0.991 ms`, `p99=1.173 ms` (`1,033/s`, `8.5x` headroom below 10 ms)
- `render_topo_card (pure-TS CPU SVG heightmap)` (ocean case): `p50=3.192 ms`, `p75=3.224 ms`, `p99=3.438 ms` (`312/s`, `2.9x` headroom below 10 ms)
- `render_topo_card land/river (17x17 CPU SVG)`: **`p50=3.973 ms`, `p75=4.043 ms`, `p99=4.181 ms` (`253/s`, `2.4x` headroom below 10 ms)**
- `@arcward/collector` MCP parity suite: `13/13` files, `69/69` tests passed (including `0-ULP` bit-exact `sampleLocalGridFast` vs `sampleLocalGrid` across inland grassland, river valley, high-rock/snowline, and custom `Ground` override fallback).
