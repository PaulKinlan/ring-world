# 2026-12-14 — Perf: accelerate ecology:createGrid & seedEcologyInitialPopulations (#6124)

**Owner:** `[antigravity hydrogen-l-tf-high]`
**Issue:** #6124 · refs #5376
**Branch:** `antigravity/perf-6124-ecology-creategrid-simd`

## Root Cause

Profiling `createEcologyGrid` (`5.58 ms` WASM vs `9.40 ms` TS on `maxCells: 512`, `18.83 ms` vs `175.65 ms` on full `tuned` grid) revealed that:
1. `fillEcologyGridCellsWasm` took only `0.050–0.060 ms` (`maxCells: 512`) / `7.90 ms` (`tuned`), while `seedEcologyInitialPopulations` consumed `~2.40–3.35 ms` (`512`) / `~10.9 ms` (`tuned`) re-running `provinceAssemblage`, `eligible` filtering, `Array.sort`, `Set` allocations, `dpowBatch`, and `Map` lookups for every unique province cell (`394–504` unique cells on `512`).
2. `warmupSteps = 16` marshaled `current`, `suitabilityQ16`, `baseTempC`, and `damageQ16` across the JS/WASM boundary `16` separate times (`1.29 ms` on `small`, `1.74 ms` on `tuned`).

## Changes

- `packages/worldgen/src/ecology/seed-wasm/` (`ecology-seed-kernel.wat`, `ecology-seed-kernel.wasm`, `bytes.ts`, `build.ts`, `runtime.ts`, `wasm.test.ts`):
  - Hand-written **2,493 B (`<= 4,096 B`)** zero-import WAT kernel with bounded 10-page linear memory (`(memory (export "mem") 10 10)`, `655,360 B`) and Fixed-Width `v128` SIMD (`i64x2` splitmix64/PCG32 + `f64x2` scoring, zero Relaxed SIMD ops).
  - Pre-sorts `tree.species` once by `id` ascending and caches per-style eligible tables once per `createEcologyGrid` call.
  - Deduplicates unique `(dom, cellS, cellU)` province cells per 2,048-cell chunk in an open-addressed WASM hash table, derives seeds (`i64.extend_i32_s` for signed `(cellS, cellU)`), scores species in parallel `i64x2`/`f64x2` lanes, selects top-12 role-diverse members with zero heap allocations, executes one chunk-wide `dpowBatch` call in JS, and computes normalized `Q16` seeding weights in WASM (`finishUniqueChunk`).
- `packages/worldgen/src/ecology/wasm/warmup.ts` + `runtime.ts`:
  - Added `warmupEcologyGridWasm(...)` for grids fitting inside a single kernel band (`cols * rows <= 2048`): uploads invariant species, link, suitability, temp, and damage tables once, executes all `warmupSteps` steps in-place inside WASM linear memory using `u16.copyWithin` halo updates, and copies `current`/`next`/`damageQ16` out once.
- `packages/worldgen/src/ecology/seed-ts.ts` + `grid.ts`:
  - Extracted `seedEcologyInitialPopulationsTs` fallback for custom `assemblageFor` callbacks / out-of-bounds guards, keeping `grid.ts` at `1,228 <= 1,373` LOC and `ecology/wasm/runtime.ts` at `450 <= 600` LOC.

## Measurements (`bench:logic --filter life`, pure Node)

- **WASM binary & init:** `ecology-seed-kernel.wasm` = **`2,493 B`** (`<= 4,096 B`), `0` imports, `655,360 B` bounded memory, synchronous compile+init **`0.016 ms`**.
- **Baseline (`20512f773`) vs This PR (`bench:logic --filter life`):**
  - `packages/worldgen ecology: createGrid` (`maxCells: 512`, `warmupSteps: 16`):
    - Before: `9.40 ms` pure-TS vs `5.58 ms` WASM (`p95 = 8.93 ms`, `1.68x`)
    - After: `9.66 ms` pure-TS vs **`2.11 ms`** WASM (`p95 = 2.51 ms`, **`4.59x`** vs pure-TS, `WASM_WINS` — **`2.64x`** faster median / **`3.56x`** faster p95 vs `origin/main` WASM)
- **Full-size grids (`warmupSteps: 0`, `init-wasm/wasm.test.ts`):**
  - `small`: `144.52 ms` pure-TS -> **`15.45 ms`** WASM (`9.35x`, down from `29.19 ms`)
  - `tuned`: `172.36 ms` pure-TS -> **`14.69 ms`** WASM (`11.73x`, down from `18.87 ms`)
  - `mangrove-deltas-v1`: `187.26 ms` pure-TS -> **`15.71 ms`** WASM (`11.92x`, down from `19.69 ms`)
- **Rule-9 `512`-cell unit budget (`seed-wasm/wasm.test.ts`):** `2.04 ms` WASM vs `5.70 ms` pure-TS (`2.80x`).

## Verification

- `pnpm --filter @arcward/worldgen exec vitest run --project node src/ecology`: 8 files, 52 tests passed (`0-ULP` parity across all 5 ring presets + custom generators).
- Stage 1 off-GPU `pnpm check --strict --browser=none` passed on `b25812772` in 104 s (`repo checks` 3.9 s, 14/14 Turbo tasks, `bundle-budget: passed`).
- Stage 2 strict Metal 3 verification run on current PR head after merging `origin/main`.
