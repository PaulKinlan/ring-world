# Performance Hill-Climb Iteration #10: `@arcward/worldgen` Sparse Volume (`src/volume/**`) — Refs #5376

**Author:** `[antigravity gemini-4-hydrogen]`
**Branch:** `antigravity/perf-5376-hillclimb-iter-10-worldgen-volume`
**Scope:** Strictly `packages/worldgen/src/volume/**` + this log (`0` edits outside `src/volume/**`, `0` Chromium).

## Summary

Executed Design 64 (`ABBAABBA`, 8 pairs, non-overlapping IQR gate) & Design 70 (`Stage-0 Pure JS/TS` vs `origin/main` Scalar WASM vs `Fixed-Width v128 SIMD` WASM) across `@arcward/worldgen/volume`:

1. **Stage-0 Pure JS/TS Hot-Path Optimisations:**
   - Consolidated duplicated xxHash32/gradient helpers (`wasm/shared.ts`), added monomorphic numeric chunk/column key packing (`tryPackChunkKey`, `tryPackColumnKey`) with overflow fallback (`store.ts`, `column-cache.ts`, `field.ts`), MRU column-slice hit guards, fast `quantiseSdf`/`dequantiseSdf` (`types.ts`), single-slice/chunk fast paths in `sampleDensityAt`/`sampleVolumeInto`, deduplicated `ensureFoundAt`/`ensureMatAt` (`field.ts`), and cached runtime fast paths (`evalBaseHeightWasm`, `evalHeightFast`, `evalMaterialFast` in `wasm/runtime.ts`).
2. **`base-kernel.wat` Fixed-Width `v128` SIMD (`3,896 B -> 4,095 B <= 4,096 B`, bounded `(memory 2 2)`):**
   - Interleaved `GXY[256]` gradient table + `4 x v128.load` + `4 x i8x16.shuffle` + `80 B` per-octave SIMD gradient cache (`7040..11199`) + `f64x2` dot/bilinear lerp (`$evalNoise2`), plus row-coherent `u`/`dcos(u)` memoization at `mem[6480..6495]` (cleared in `resetCaches()`). Frozen imports unchanged (`['env.dsin', 'env.dcos']`), `0` Relaxed SIMD.
3. **`volume-kernel.wat` Fixed-Width `v128` SIMD (`2,261 B -> 3,333 B <= 4,096 B`, bounded `(memory 8 8)`):**
   - Added bounded `(memory (export "mem") 8 8)` max-page declaration (`0` imports, `0` Relaxed SIMD).
   - Vectorized `colDensityAtH` (`scanColumnSurface`): `f64x2` `quantiseSdf2`, `v128.load32_zero` + `i16x8`/`i32x4` sign-extension + `v128.bitselect` sentinel replacement, `v128.any_true` unedited early exit, and `f64x2` trilinear weight & SDF interpolation.
   - Vectorized `fillPaddedVoxels`: per-row `rowHasEdits` check + inlined `f64x2` `quantiseSdf2` + `i64x2.bitmask` foundation/surface/rock 16-bit packed stores across unedited rows and unedited `s`-chunk pairs (`0-ULP` bit-exact).
4. **Tests & Allowlist Guards:**
   - Added `packages/worldgen/src/volume/wasm-simd.test.ts` verifying bounded `(memory 2 2)` / `(memory 8 8)`, `<= 4,096 B`, Fixed-Width `v128` SIMD presence, `0` Relaxed SIMD opcodes, `0-ULP Object.is` parity across `-0.0`/subnormals/Great-Ring seam/rim, and isolated `vi.resetModules()` no-SIMD `WebAssembly.CompileError` pure-TS fallback parity.
   - Kept all files within allowlist LOC caps (`field.ts`: `1,138 <= 1,143`, `ground.ts`: `810 <= 810`, `raycast.ts`: `661 <= 661`, `wasm/runtime.ts`: `609 <= 638`).

## Hypothesis Ledger

| Hypothesis | Verdict | Evidence / Reason |
| --- | --- | --- |
| `H1`: Stage-0 JS/TS numeric `Map` keys, MRU slice cache, `shared.ts`, single-chunk `sampleDensityAt` | **KEEP** | End-to-end Pure-TS & WASM host gains (`sample1k` `-28.1%`, `ray60` `-23.0%`), `0-ULP` |
| `H2a`: `base-kernel.wat` `f64x2.replace_lane` + `d2Sec` without gradient cache | **DROP** | Regressed `ABBAABBA` vs `origin/main` WASM by `+20.8%..+24.6%` across all 6 ops |
| `H2b`: `base-kernel.wat` `4 x v128.load` + `4 x i8x16.shuffle` + `80 B` cache + `$hashY` + `prevCosU` | **KEEP** | `4,095 B <= 4,096 B`; won `6/6` `ABBAABBA` (`-13.2%..-28.6%`, `iqrNonOverlap=true`), `0-ULP` |
| `H2c`: Fold `nLp` into `evalProvinceBlend` alongside `prevCosU` (`base-v5`) | **DROP** | Compiled to `4,164 B > 4,096 B` cap |
| `H3`: `volume-kernel.wat` `(memory 8 8)` + `f64x2` `colDensityAtH` + `fillPaddedVoxels` | **KEEP** | `3,333 B <= 4,096 B`; won `5/5` `ABBAABBA` (`-38.4%..-79.6%`, `iqrNonOverlap=true`), `0-ULP` |
| `H4`: Fast cached runtime & no-alloc SU path in `wasm/runtime.ts` | **KEEP** | `fillPaddedChunk 34^3` edited `167.84 -> 133.58 us`; `wasm.test.ts` `fill34x8` `21.33x..30.28x` vs TS |

## Kernel-Level `ABBAABBA` (8 Pairs) vs `origin/main` Scalar WASM

| Kernel / Workload | `origin/main` Scalar WASM | Final Fixed-Width `v128` SIMD | Delta | IQR Non-Overlapping |
| --- | --- | --- | --- | --- |
| `base-kernel`: `fillBaseGridRect 34x34` | `232.80 us` | `181.24 us` | **`-22.1%`** | `true` |
| `base-kernel`: `fillBaseGridRect 16x16` | `50.12 us` | `35.79 us` | **`-28.6%`** | `true` |
| `base-kernel`: `evalBaseAt x1000 (strided)` | `235.45 us` | `197.79 us` | **`-16.0%`** | `true` |
| `base-kernel`: `evalBaseAt x1000 (walk)` | `214.65 us` | `155.50 us` | **`-27.6%`** | `true` |
| `base-kernel`: `evalBaseFoundationAt x1000` | `520.31 us` | `373.23 us` | **`-28.3%`** | `true` |
| `base-kernel`: `raycastBaseGround x40` | `220.38 us` | `191.24 us` | **`-13.2%`** | `true` |
| `volume-kernel`: `fillPaddedVoxels 34^3 (unedited)` | `180.11 us` | `36.72 us` | **`-79.6%`** | `true` |
| `volume-kernel`: `fillPaddedVoxels 34^3 (edited)` | `191.56 us` | `52.17 us` | **`-72.8%`** | `true` |
| `volume-kernel`: `fillPaddedVoxels 18^3 (edited)` | `26.79 us` | `7.37 us` | **`-72.5%`** | `true` |
| `volume-kernel`: `scanColumnSurface (edited)` | `0.78 us` | `0.48 us` | **`-38.5%`** | `true` |
| `volume-kernel`: `scanColumnSurface (unedited)` | `0.77 us` | `0.47 us` | **`-38.4%`** | `true` |

## 3-Way End-to-End `ABBAABBA` (8 Pairs): Stage-0 Pure JS/TS vs Final SIMD WASM

| End-to-End Volume Workload | Stage-0 Pure TS | Final `v128` SIMD WASM | Delta (Speedup) | IQR Non-Overlapping |
| --- | --- | --- | --- | --- |
| `fillBaseGridRect 34x34` | `255.97 us` | `147.95 us` | **`-42.2%` (`1.73x`)** | `true` |
| `getColumnSlice cold 16x16 x8` | `749.25 us` | `580.10 us` | **`-22.6%` (`1.29x`)** | `true` |
| `fillPaddedChunk 34^3 (edited)` | `1,187.00 us` | `101.56 us` | **`-91.4%` (`11.69x`)** | `true` |
| `fillPaddedChunk 34^3 (unedited)` | `950.53 us` | `50.39 us` | **`-94.7%` (`18.86x`)** | `true` |
| `fillPaddedChunk 18^3 (edited)` | `170.18 us` | `21.57 us` | **`-87.3%` (`7.89x`)** | `true` |
| `groundWithVolume.heightAt x200` | `1,697.87 us` | `395.26 us` | **`-76.7%` (`4.30x`)** | `true` |
| `sampleDensityAt x1000 (edited)` | `1,275.56 us` | `774.56 us` | **`-39.3%` (`1.65x`)** | `true` |
| `raycastVolume x40 (unedited 400 m)` | `464.05 us` | `359.37 us` | **`-22.6%` (`1.29x`)** | `true` |
| `raycastVolume x60 (edited)` | `894.51 us` | `842.12 us` | **`-5.9%` (`1.06x`)** | `true` |

## Checks & Binary Budgets

- `base-kernel.wasm`: `4,095 B <= 4,096 B`, `(memory 2 2)`, imports `['env.dsin', 'env.dcos']`, `0` Relaxed SIMD.
- `volume-kernel.wasm`: `3,333 B <= 4,096 B`, `(memory 8 8)`, `0` imports, `0` Relaxed SIMD.
- `node --experimental-strip-types packages/worldgen/src/volume/wasm/build.ts --check`: PASS.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/`: `5/5` files, `37/37` tests PASS (`0-ULP Object.is` parity across TS fallback, `origin/main` Scalar WASM, and `v128` SIMD WASM; `wasm.test.ts` `measureBudget`: `fill34x8` `21.33x`, `height100` `7.04x`, `ray60` `1.07x`, `col8cold` `1.53x`, `rayUnt40` `1.22x` with `baseRay40=1.33 ms`).
- `pnpm --filter @arcward/tool-check test:node`: `22/22` files, `174/174` tests PASS.
- Off-GPU strict gate (`TURBO_FORCE=true pnpm check --strict --browser=none`): verified on exact final committed HEAD before PR ready check.
