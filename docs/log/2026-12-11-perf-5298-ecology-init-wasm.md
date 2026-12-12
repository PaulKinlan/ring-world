# `createEcologyGrid` zero-import WAT/WASM initialization kernel (`Closes #5298`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/perf-5298-ecology-init-wasm`
- **Issue:** `#5298`

## Problem

While `stepEcologyCols` (`ecology/wasm/ecology-step-kernel.wasm`, `#1339`) and `listActiveMigrationCorridors` (`ecology/migration-wasm/migration-kernel.wasm`) already execute in WASM, `createEcologyGrid` (`packages/worldgen/src/ecology/grid.ts`) still runs its entire per-cell initialization across up to `60,080–63,630` cells × `32` species (`1.92M–2.04M` slots) in pure TypeScript:

- `small` (`2,458×25`): `458.08 ms` warm (`930.96 ms` with default `warmupSteps = 16`)
- `tuned` (`1,414×45`): `296.20 ms` warm
- `great` (`6,008×10`): `374.03–585.87 ms` warm (`1,237.31 ms` with default `warmupSteps = 16`)
- `mangrove-deltas-v1` (`tuned` custom generator): `290.16 ms` warm

## Plan

Strictly inside `packages/worldgen/src/ecology/**`:

1. Add zero-import `<= 4,096 B` WAT/WASM kernel `packages/worldgen/src/ecology/init-wasm/ecology-init-kernel.wat` (+ `build.ts`, `bytes.ts`, `runtime.ts`, `wasm.test.ts`).
2. Batch coarse `ring-v1` height, 2-octave climate fields + bilinear rain lookup (with zero-import two-phase `@arcward/detmath` `dexp`), `landMaskQ16`, and `suitabilityQ16` across cell strips with exact `0-ULP` parity.
3. Replace scalar `sampleProvinceInto` + string-keyed assemblage lookup with `sampleProvinceBatch` + compiled numeric seeding tables, preserving `createEcologyGridTs` fallback and existing FNV-1a goldens.
