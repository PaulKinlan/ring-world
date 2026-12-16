# 2026-12-15 — Perf: `water/fine/wasm/fine-kernel.wat` fixed-width SIMD & RAM tightening (`#6728`, `Refs #5376`)

## Goal
Vectorize `packages/worldgen/src/water/fine/wasm/fine-kernel.wat` (`3,631 B`, `0` SIMD, `(memory 2 256)`) using fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), optimize `water/fine` TS paths, tighten linear memory page limits, and ensure deterministic idle disposal (`0 B` when idle) while preserving bit-exact parity across all `water/fine` and `water` tests.

## Baseline (`origin/main`)
- `fine-kernel.wasm`: `3,631 B <= 4,096 B`, `0` SIMD ops, `0` imports, `(memory (export "mem") 2 256)` (`128 KiB` initial / `16 MiB` ceiling, persistent in `cachedRuntime`).
- Isolated `fine-kernel.wasm` microbenchmark (`16x16` lattice, `node`, steady-state):
  - `applySubNoiseAndSea(16x16)`: `4.26 us`
  - `floodSubLattice(16x16)`: `8.21 us`
  - `propagateLevelsAndFlow(16x16)`: `0.86 us`
  - `buildCarveBucketsAndLakeNear(16x16, 16seg)`: `1.20 us`
- End-to-end `fine.test.ts` / `wasm.test.ts`:
  - `fine water lattice great (depth 3, leaf 4096 m)`: `0.22 ms/leaf`
  - `L12 tile`: `tuned cold=9.00 ms / warm=0.29 ms`, `great cold=5.00 ms / warm=0.10 ms`

## Changes
1. **`packages/worldgen/src/water/fine/wasm/fine-kernel.wat`** (+ compiled `fine-kernel.wasm` & `bytes.ts`):
   - Tightened linear memory bounds from `(memory (export "mem") 2 256)` to `(memory (export "mem") 1 32)` (`64 KiB` initial `-50%`, `2 MiB` ceiling `-87.5%`).
   - Added 4-lane fixed-width SIMD `$lane4` / `$hash2_4` (`i32x4` xxHash32 avalanche matching `$hash2` bit-for-bit) and vectorized:
     - `applySubNoiseAndSea`: 4-lane `tie[]` hash + `v128.store` fill with scalar tail, and 4-corner `(v00, v01, v10, v11)` `i32x4` hashing + `f64x2` bilinear `$a`/`$b2` interpolation inside `$colLoop`.
     - `propagateLevelsAndFlow`: 2-wide `f32x4.demote_f64x2_zero` + `i64.store` in `$demoteLoop` with odd tail.
     - `buildCarveBucketsAndLakeNear`: 16-byte `v128.store` zeroing in `$zeroCounts` with scalar tail.
   - Binary hygiene: `4,012 B <= 4,096 B` (`84 B` headroom), `51` fixed-width WASM SIMD ops (`wasm-objdump`), `0` Relaxed SIMD ops, `0` imports.
2. **`packages/worldgen/src/water/fine/wasm/index.ts`** (`608 <= 609` LOC allowlist):
   - Tightened `MAX_WASM_BYTES = 32 * 65_536` matching `(memory 1 32)`.
   - Wired `createWasmIdleController` (`disposeWaterFineWasm()`, `getWaterFineWasmMemoryBytesForTest()`, `idleController.touch()`) while caching `cachedMod` so idle disposal drops WASM linear memory from `65,536 B -> 0 B` without recompilation.
   - Replaced JS float32->float64 promotion loop with native `level.set(level32.subarray(0, n))` and extracted `validGridCount()`.
3. **`packages/worldgen/src/water/fine/sublattice.ts`** (`1,558 <= 1,560` LOC) & **`carve.ts`** (`870 <= 871` LOC):
   - Replaced `Float32Array.from` / `Float64Array.from` typed-array conversions with native `new Float32Array(...)` / `new Float64Array(...)`.
   - Reused module-level `scrColSw` / `scrColGi` scratch arrays in `buildSubLattice`, and flattened 16 separate `field(k)` passes over `segs` into one single loop in `carve.ts`.
4. **`packages/worldgen/src/water/fine/wasm/wasm.test.ts`**:
   - Added fixed-width SIMD / `(memory 1 32)` / zero-Relaxed-SIMD checks and fake-timer idle disposal + `32`-page cap + parity test.

## Measurements (AFTER)
- Isolated `fine-kernel.wasm` microbenchmark (`16x16`, `node`, steady-state):
  - `applySubNoiseAndSea(16x16)`: `4.26 us -> 2.50 us` (**`1.70x`** faster)
  - `propagateLevelsAndFlow(16x16)`: `0.86 us -> 0.76 us` (**`1.13x`** faster)
  - `buildCarveBucketsAndLakeNear(16x16, 16seg)`: `1.20 us -> 0.98 us` (**`1.22x`** faster)
  - `floodSubLattice(16x16)`: `8.21 us -> 8.29 us`
- End-to-end `water/fine` (`27/27` tests passing, bit-exact parity across orbital/tuned/great):
  - `fine water lattice great (depth 3, leaf 4096 m)`: `0.22 ms -> 0.18 ms/leaf` (`1.22x`)
  - `L12 tile tuned`: `cold=9.00 -> 8.00 ms`, `warm=0.29 -> 0.27 ms`
  - `L12 tile great`: `cold=5.00 -> 4.00 ms`, `warm=0.10 ms`
  - Linear RAM: `65,536 B` active (`-50%` initial vs `131,072 B`), `2 MiB` ceiling (`-87.5%` vs `16 MiB`), `0 B` after `1000ms` idle.
- `node packages/worldgen/src/water/fine/wasm/build.ts --check`: `4,012 B <= 4,096 B`
- `biome check` on `packages/worldgen/src/water/fine/`: `8` files passed.
- Stage 1 (`--strict --browser=none`, `0` Chromium) on `5b9685724`: `pnpm check passed on 5b9685724 in 121 s` (`@arcward/worldgen:test:node` `180/181`, `1,024/1,025`; `@arcward/tool-check` `31/31`, `233/233`).
- Stage 2 (`pnpm check --strict` after merging `origin/main@fa1bfec28`) on `9ac1e27b5`: `pnpm check passed on 9ac1e27b5 in 96 s` (`@arcward/worldgen:test:browser`: `23/23` files, `34/34` tests passed in `3.40 s`, `Tasks: 17/17`, `bundle-budget: passed`).
