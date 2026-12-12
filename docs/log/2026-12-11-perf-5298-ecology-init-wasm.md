# `createEcologyGrid` zero-import WAT/WASM initialization kernel (`Closes #5298`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/perf-5298-ecology-init-wasm`
- **Issue:** `#5298`

## Problem

While `stepEcologyCols` (`ecology/wasm/ecology-step-kernel.wasm`, `#1339`) and `listActiveMigrationCorridors` (`ecology/migration-wasm/migration-kernel.wasm`) already run in WASM, `createEcologyGrid` (`packages/worldgen/src/ecology/grid.ts`) still initialized all grid cells (`up to 60,080–63,630 cells × 32 species = 1.92M–2.04M slots`) in pure TypeScript:
- `sampleCoarse` called per cell (allocating discarded `albedo`/`water`/`material` objects),
- `climateInto` crossed JS->WASM per cell,
- `computeStaticSuitability` looped ~2M times in pure JS, and
- `sampleProvinceInto` + template-string `${styleEntry.index}:${cellS}:${cellU}` assemblage caching ran per cell.

## What changed

All changes are confined strictly to `packages/worldgen/src/ecology/**`:

1. **`packages/worldgen/src/ecology/init-wasm/ecology-init-kernel.wat` (`3,054 B <= 4,096 B`, `0` external WASM imports, bounded `(memory 6 8)`):**
   - `prepareRows`: precomputes bilinear climate-rain row coordinates and 5-octave Y lattice terms once per row (`rows <= 256`).
   - `prepInitChunk`: precomputes separable column X hash lanes/weights (`3` builder + `2` climate octaves) once per column in strips of `<= 2,048` cells, evaluates uncarved `ring-v1` coarse height (or reads pre-filled `CHUNK_HEIGHT` for custom generators), climate `tempC`, bilinear `rainBase`, and writes the `dexp` argument buffer for zero-import two-phase `@arcward/detmath` `dexp`.
   - `finishInitChunk`: computes `rainMm`, `wetness`, `landMaskQ16`, `baseTempC`, `baseWetnessQ16`, and all `spCount <= 32` static suitability weights (`0-ULP` bit-exact JS `Math.round` / Option B skylight parity).
2. **`packages/worldgen/src/ecology/init-wasm/{build.ts,bytes.ts,runtime.ts,wasm.test.ts}`:**
   - Deterministic `wat2wasm` build/verification (`<= 4,096 B`, `0` imports), `atob`-free base64 loader, bounds/fallback guards (`setForceEcologyInitWasmFallback`), `0-ULP` parity tests across all 5 ring presets, closed cylinders / Option B skylights, custom generators, custom `assemblageFor`, and Rule-9 `@arcward/perfkit` `measureBudget` benchmarks.
3. **`packages/worldgen/src/ecology/grid.ts`:**
   - Exported `createEcologyGridTs` reference fallback; wired `createEcologyGrid` to `fillEcologyGridCellsWasm` + `sampleProvinceBatch` + integer-keyed pre-resolved `(slots, weightsQ16)` seeding (`seedEcologyInitialPopulations`).

## Measurements (`Node v25.3.0`, Apple M4 Pro, `@arcward/perfkit` `measureBudget`, `factor = 1.00`)

| Target (`warmupSteps: 0`) | Pure TS (`createEcologyGridTs`) | WAT/WASM (`createEcologyGrid`) | Speedup |
| --- | ---: | ---: | ---: |
| `small` (`2,458×25 = 61,450` cells × `32` sp) | `171.16 ms` | **`40.46 ms`** | **`4.23x`** |
| `tuned` (`1,414×45 = 63,630` cells × `32` sp) | `177.38 ms` | **`30.48 ms`** | **`5.82x`** |
| `tuned` `fillEcologyGridCellsWasm` isolated | — | **`21.44 ms`** | — |
| `mangrove-deltas-v1` (`tuned` custom) | `203.24 ms` | **`48.92 ms`** | **`4.15x`** |

*(Note: TS baseline `createEcologyGridTs` already uses WASM `climateInto` & `sampleProvinceInto`, so uplift over pure scalar JS evaluation is even larger.)*

## Verification

- `node packages/worldgen/src/ecology/init-wasm/build.ts --check`: `3,054 bytes (<= 4096, 0 imports)` PASS.
- `src/ecology/init-wasm/wasm.test.ts`: `5/5` PASS (`3.52 s`), `0-ULP` bit-exact parity across all 5 ring presets, closed O'Neill Option B cylinder, custom generators, and custom `assemblageFor`.
- Off-GPU check (`2b025f555`): `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `47 s` (`0` cached: `19/19` repo checks, `14/14` Turbo tasks across `@arcward/worldgen`, `@arcward/sim`, `@arcward/web`, `@arcward/collector`).
- Full Chromium check (`HEAD`): verified on final PR commit prior to marking Ready (recorded in PR receipt comment).
