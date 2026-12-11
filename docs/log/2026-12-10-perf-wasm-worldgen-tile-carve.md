# 2026-12-10 — Batch 67x67 Tile Water-Carve WAT/WASM Kernels (`@arcward/worldgen`)

- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-worldgen-tile-carve`
- **Tracking:** `Refs #1203`

## Profiling Findings

After landing `#4750` (gully fast-reject), `#4754` (`gatherRegion` O(1) lattice bounds), `#4764` (`prepareProvince` WAT/WASM), and `#4777` (`overview-kernel.wat`), a full sub-stage CPU profile of `@arcward/worldgen` on `small`, `orbital`, `tuned`, and `great` rings revealed that the per-sample `carveInSet` loop (`4,489` JS calls per tile in `packages/worldgen/src/terrain/tile.ts`) dominated `generateTile`:

| Preset & Tile | `fillTileBaseHeightsWasm` | `gatherRegion` | Prior JS `carveInSet` x4489 | `classifyTileMaterialsWasm` | Carve Share |
| --- | ---: | ---: | ---: | ---: | ---: |
| `small` L0 dry | `0.334 ms` | `0.006 ms` | `0.510 ms` | `0.020 ms` | `57%` |
| `small` L12 | `0.037 ms` | `0.029 ms` | `1.576–4.491 ms` | `0.014 ms` | `89%` |
| `orbital` L0 lake | `0.319 ms` | `0.002 ms` | `1.721 ms` | `0.015 ms` | `83%` |
| `tuned` L0 river | `0.421 ms` | `0.002 ms` | `2.121 ms` | `0.015 ms` | `83%` |
| `great` L0 lake | `0.428 ms` | `0.002 ms` | `1.684 ms` | `0.015 ms` | `80%` |
| `great` L12 | `0.029 ms` | `0.029 ms` | `0.568–0.646 ms` | `0.006 ms` | `90%` |

Across all 5 ring classes and all 13 LOD levels, `carveInSet` accounted for `57%–96%` of total `generateTile` time, and `tile.ts` also allocated and `.fill(NaN)`'d ~30 KiB of unused `waterSurface`/`waterFlow`/`waterKind` typed arrays on every dry tile.

## Changes Made

1. **`packages/worldgen/src/water/carve/tile-wasm/tile-gully-lake-kernel.wat`** (`3,994 B <= 4,096 B`, `0` imports, `4` static pages / `0` `memory.grow`):
   - `applyGullyRect`: evaluates exact `gullyDepth` (`streams.ts`) over rectangular `(c0..c1, r0..r1)` tile runs with register-cached jitter & meander lattice lookups, `ANY_LO_M`/`ANY_HI_M` + `MEANDER_REACH_M` early-outs, and optional `GULLY_DONE` mask for multi-province coarse overlap.
   - `evalLakes`: unified coarse (`lakeAt`) and cross-block fine (`2x2` bilinear) lake stencil evaluator with a 1-cell cached `$valueNoise2` / `$valueNoise2Periodic` (`f64` `periodS` + `i64.trunc_f64_s` -> `i32.wrap_i64` for `periodS > 2^31` on Great rings).
   - `finalizeSimple`: ultra-fast `fround` + `minH`/`maxH` + sea-water pass (skipping interior water scan entirely when `minH > waterLevelM + 1`) used by the `80–95%` of L0–L7 tiles with zero overlapping segments and zero lakes, avoiding any second-module copy.
2. **`packages/worldgen/src/water/carve/tile-wasm/tile-seg-kernel.wat`** (`3,318 B <= 4,096 B`, `0` imports, `9` static pages / `0` `memory.grow`):
   - `applySegments`: batched active-segment valley/bank/levee/meander/flow carving with exact `@arcward/detmath` `lerp`/`smoothstep`, canonical ordering, and exact `segFlowDir` + `quantiseWaterFlow`.
   - Exact arbitrary-`m` incremental contributor combiner (`$addContrib`): maintains `max(cut)`, exact monotone damped `max(raise)` via `DAMP0 = prod(1 - d_j)`, and non-trivial `0 < d < 1` counter; flags `OVERFLOW_LIST` only when a single pixel is simultaneously damped by `>= 2` distinct narrow bank edges (`0 < d < 1`) and raised by a 3rd+ contributor, where `runtime.ts` invokes `carveInSet` on just those rare pixels for 0-ULP fidelity.
   - `applyLakeHits` & `finalizeFull`: merges lake hits in exact per-province / fine-grid order and emits `heights`, `minH`/`maxH`, `waterKind`, `waterSurface`, and `waterFlow`.
3. **`packages/worldgen/src/water/carve/tile-wasm/runtime.ts`** & **`packages/worldgen/src/terrain/tile.ts`**:
   - Dual-mode segment dispatch: deduplicated segment-outer `[c0..c1] x [r0..r1]` boxes for `step < cellM` (`L0..L9`), and O(1) row/col clipped sparse bucket probing for `step >= cellM` (`L10..L12`).
   - Defers allocating `waterSurface`, `waterFlow`, and `waterKind` until `anyWater === true`, eliminating ~30 KiB per dry tile.
   - Transparently falls back to the pure-TS `carveInSet` loop when `useWasm` is false (`generateTileTs`) or dynamic Wasm is unavailable.
4. **`packages/worldgen/src/water/carve/tile-wasm/build.ts`**, **`bytes.ts`**, **`wasm.test.ts`**:
   - Reproducible `wat2wasm` build/check script, base64 bindings, binary/zero-import guards, 5-class 0-ULP parity suite, synthetic 3+ overlapping non-trivial bank-damping overflow test, and `measureBudget` benchmarks.

## Measurements

### 0-ULP Bit-Exact Verification
- Swept `911` tiles across all 5 ring classes (`small`, `bishop`, `orbital`, `tuned`, `great`), all 13 LOD levels (`L0..L12`), `373` river tiles, `201` lake tiles, `130` wrap-seam tiles (`s = 0`), and `130` rim-wall tiles (`u = ±halfWidthM`): **`0` bit differences** across `heights` (`Uint32Array`), `minH`/`maxH`, `material`, `waterKind`, `waterSurface`, and `waterFlow`.
- `terrain/golden.test.ts`, `terrain/seam.test.ts`, `terrain/wasm.test.ts`, `water/carve/*`, and `water/fine/*`: all PASS (`0` golden drift).

### End-to-End `generateTile` Speedup (vs prior WASM-base + JS `carveInSet`)

Measured in Node on Apple Silicon (`25` iterations after `3` warmups; `BUDGETS.tileGenMs = 4.0 ms`):

| Preset | L0 dry | L0 river | L0 lake | L4 river | L12 |
| --- | --- | --- | --- | --- | --- |
| `small` | `0.826 -> 0.461 ms` (`1.79x`) | `1.626 -> 0.440 ms` (`3.69x`) | `2.207 -> 0.475 ms` (`4.64x`) | `1.105 -> 0.334 ms` (`3.30x`) | `1.672 -> 0.261 ms` (`6.41x`) |
| `bishop` | `0.981 -> 0.508 ms` (`1.93x`) | `1.493 -> 0.356 ms` (`4.19x`) | `1.354 -> 0.391 ms` (`3.47x`) | `0.961 -> 0.238 ms` (`4.03x`) | `1.415 -> 0.350 ms` (`4.05x`) |
| `orbital` | `1.053 -> 0.387 ms` (`2.72x`) | `2.564 -> 0.529 ms` (`4.85x`) | `1.813 -> 0.420 ms` (`4.32x`) | `1.151 -> 0.318 ms` (`3.62x`) | `0.647 -> 0.121 ms` (`5.34x`) |
| `tuned` | `1.208 -> 0.492 ms` (`2.46x`) | `3.011 -> 0.637 ms` (`4.73x`) | `1.800 -> 0.425 ms` (`4.23x`) | `2.556 -> 0.568 ms` (`4.50x`) | `0.498 -> 0.062 ms` (`7.98x`) |
| `great` | `0.986 -> 0.532 ms` (`1.85x`) | `3.067 -> 0.531 ms` (`5.78x`) | `2.165 -> 0.548 ms` (`3.95x`) | `2.868 -> 0.473 ms` (`6.06x`) | `0.561 -> 0.084 ms` (`6.68x`) |

`measureBudget` (`wasm.test.ts` x5 repeats):
- `small`: `L0 river = 0.396–0.399 ms` vs `1.105–1.192 ms` (`2.79x–2.99x`); `L12 = 0.230–0.263 ms` vs `1.617–1.750 ms` (`6.15x–7.53x`)
- `great`: `L0 river = 0.603–0.624 ms` vs `2.860–2.952 ms` (`4.73x–4.82x`); `L12 = 0.232–0.239 ms` vs `0.775–0.803 ms` (`3.24x–3.38x`)

## Checks

- `node --experimental-strip-types packages/worldgen/src/water/carve/tile-wasm/build.ts --check`: PASS (`3,994 B` & `3,318 B`, both `<= 4,096 B`, `0` imports)
- `pnpm --filter @arcward/worldgen exec vitest run --project node --repeats 5 src/water/carve/tile-wasm/wasm.test.ts`: PASS (`4/4` x 5)
- Off-GPU `pnpm check --browser=none --no-shared-browser`: **`pnpm check passed on 45bfe9ffc in 60 s`** (`19/19` repo checks incl. `wasm-budget` & `ip-hygiene`, `14/14` affected Turbo tasks, `@arcward/web:test:node` `278/278` / `1,565/1,565`)
- Full `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (merged cleanly with `origin/main` `1540618c9`, uncached `@arcward/worldgen:test:browser` `0` cached): **`pnpm check passed on f2a6f6c0a in 76 s`** (`19/19` repo checks in `6.1 s`; `14/14` Node/lint/typecheck/build tasks in `59.8 s`, incl. `@arcward/worldgen` `127/128`, `@arcward/sim` `85/86`, `@arcward/collector` `37/37` + dry-run build, `@arcward/web` `279/279` + `build`; `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests PASS in `7.61 s`**, `0` golden drift):
  - Chromium `generateTile` (`terrain/perf.browser.test.ts`, budget `4.0 ms`, runner `1.00`):
    - `great`: `L0 = 0.487 ms`, `L6 = 0.412 ms`
    - `orbital`: `L0 = 0.505 ms`, `L6 = 0.363 ms`
    - `small`: `L0 = 0.498 ms`, `L6 = 0.351 ms`
    - `tuned`: `L0 = 0.388 ms`, `L6 = 0.283 ms`
    - `heightAt = 0.843 us/call`, `sampleCoarse = 0.222 us/call`
