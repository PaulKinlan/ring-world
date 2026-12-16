# Log: Biome Generator WASM SIMD Vectorization & Idle Disposal (`obsidian-steppes`, `bioluminescent-fjords`, `coral-atoll`)

- **Issue:** `#6743` (`Refs #5376`, Batch 5)
- **Date:** 2026-12-16
- **Tool:** `[antigravity worker]`
- **Branch:** `antigravity/perf-generators-obsidian-biolum-coral-simd`

## Summary

Vectorized the Perlin/FBM/Ridged terrain kernels for `obsidian-steppes-v1`, `bioluminescent-fjords-v1`, and `coral-atoll-v1` using Fixed-Width WebAssembly SIMD (`i32x4`, `f64x2`, `v128`), preserved `0-ULP` bit-exact parity (`heights`, `material`, `minH`, `maxH`) with zero imports and strict `<= 4,096 B` synchronous compile caps, and wired bounded idle-instance disposal (`createWasmIdleController`, `0` `Date.now()`) freeing static `2`-page (`131,072 B`) linear memory to `0 B` on idle timeout.

## Changes

1. **`obsidian-steppes-wasm/`**
   - `obsidian-steppes-kernel.wat`: Replaced scalar `$gIdx`/`$perlinCell` inner loops with `$hash4GradMix` (`i32x4` 4-corner hash+mix), SoA span tables (`COL_SPAN_END@10400`, `COL_HPAIR@10672`, `COL_TX@11216`, `COL_SX@11760`, `COL_U@124688`), shared `$evalPerlinRowSpan` (`f64x2` paired-column evaluator reused for both `$accumField` FBM/ridged layers and row-wise `plateauField` into `WORK_X@9312`), and `f64x2` `normPairLp` normalization.
   - `runtime.ts` / `wasm.test.ts`: Wired `createWasmIdleController`, exported `disposeObsidianSteppesWasmInstance()` and `getObsidianSteppesWasmMemoryBytesForTest()`, cleared idle timer on `resetObsidianSteppesWasmForTest()`, and added idle-release (`131,072 B -> 0 B`), `mem.grow(1)` `RangeError` static 2-page bound, and `L6` budget checks.

2. **`bioluminescent-fjords-wasm/`**
   - `bioluminescent-fjords-kernel.wat`: Applied identical `$hash4GradMix` (`i32x4`), SoA span layout (`COL_U@124816` cleanly past `COL_OPTB_FLAGS@124736..124802`), shared `$evalPerlinRowSpan` (`f64x2` for `$accumField` + row-wise `benchFbm` into `WORK_X@9312`), and `f64x2` normalization.
   - `runtime.ts` / `wasm.test.ts`: Wired `createWasmIdleController`, exported `disposeBioluminescentFjordsWasmInstance()` and `getBioluminescentFjordsWasmMemoryBytesForTest()`, and added idle-release (`131,072 B -> 0 B`), `mem.grow(1)` `RangeError`, and `L6` budget tests.

3. **`coral-atoll-wasm/`**
   - `coral-atoll-kernel.wat`: Added `$gIdx4` (`i32x4` 4-corner gradient index lookup), SoA span tables (`COL_SPAN_END@12672`, `COL_HPAIR@12944`, `COL_TX@13488`, `COL_SX@14032`, `COL_U@91024`), `f64x2` `pairLp` accumulation, and `f64x2` `normPairLp` normalization in `$accumFbm`.
   - `runtime.ts` / `wasm.test.ts`: Wired `createWasmIdleController`, exported `disposeCoralAtollWasmInstance()` and `getCoralAtollWasmMemoryBytesForTest()`, and added idle-release (`131,072 B -> 0 B`), `mem.grow(1)` `RangeError`, and `L6` budget tests.

## Binary Metrics (`wasm-objdump -d` & Static Memory)

| Kernel | Before Size | After Size (Cap `4,096 B`) | Fixed-Width SIMD Ops | Relaxed SIMD Ops | Static Memory (Active -> Idle) |
| --- | ---: | ---: | ---: | ---: | --- |
| `obsidian-steppes-kernel.wasm` | `3,032 B` | `3,801 B` | `87` | `0` | `131,072 B` (`2` pages) `-> 0 B` |
| `bioluminescent-fjords-kernel.wasm` | `3,192 B` | `3,961 B` | `87` | `0` | `131,072 B` (`2` pages) `-> 0 B` |
| `coral-atoll-kernel.wasm` | `3,370 B` | `3,961 B` | `78` | `0` | `131,072 B` (`2` pages) `-> 0 B` |

## Tile Timing Measurements (Node / V8, `presets.small`)

Measured via `@arcward/perfkit` `measureBudget` (`round-trip` with warmup) and `200`-tile steady-state average on the same host before and after vectorization:

| Generator | LOD | TS `measureBudget` | WASM Before (`measureBudget`) | WASM After (`measureBudget`) | WASM Steady-State (`200`-tile avg) | Speedup (Before -> After / vs TS) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `obsidian-steppes-v1` | `L0` | `5.844 ms` (`6.361 ms`) | `0.251 ms` | `0.160 ms` (`0.120 ms` test) | `0.1252 ms/tile` | `1.57x`–`2.00x` WASM / `39.76x`–`47.2x` vs TS |
| `obsidian-steppes-v1` | `L6` | `5.794 ms` (`6.869 ms`) | `0.262 ms` | `0.173 ms` | `0.1363 ms/tile` | `1.51x`–`1.92x` WASM / `39.61x` vs TS |
| `bioluminescent-fjords-v1` | `L0` | `5.910 ms` (`6.417 ms`) | `0.278 ms` | `0.199 ms` (`0.167 ms` test) | `0.1566 ms/tile` | `1.40x`–`1.78x` WASM / `32.24x`–`33.8x` vs TS |
| `bioluminescent-fjords-v1` | `L6` | `6.209 ms` (`6.148 ms`) | `0.297 ms` | `0.202 ms` | `0.1830 ms/tile` | `1.47x`–`1.62x` WASM / `30.47x` vs TS |
| `coral-atoll-v1` | `L0` | `8.655 ms` (`9.185 ms`) | `0.232 ms` | `0.242 ms` (`0.223 ms` test) | `0.1726 ms/tile` | `1.34x` steady-state WASM / `37.89x`–`40.2x` vs TS |
| `coral-atoll-v1` | `L6` | `5.485 ms` (`6.232 ms`) | `0.186 ms` | `0.184 ms` | `0.1507 ms/tile` | `1.23x` steady-state WASM / `33.80x` vs TS |

## Verification

- `build.ts --check` passed on all 3 kernels (`3,801 B`, `3,961 B`, `3,961 B`, `0` imports, `WebAssembly.validate` true).
- Targetted `vitest run --project node` across all 3 `wasm.test.ts` + `wasm-memory-bounds.test.ts` + `wasm-idle.test.ts`: `5/5` files (`22/22` tests) passed (`0-ULP` parity, idle disposal `131,072 B -> 0 B`, `mem.grow(1)` `RangeError`).
- `biome check`: `Checked 12 files in 34ms. No fixes applied.`
- Full generator suite: `vitest run --project node src/generators` (`44/44` files, `225/225` tests passed in `13.12 s`).
- Stage-1 off-GPU check on `92344fa1d`: `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` passed in `94 s` (`repo checks: 4.8 s`, `Tasks: 17/17`, `@arcward/worldgen:test:node: 180 passed | 1 skipped`, `bundle-budget: passed`).
- Stage-2 full browser check on `3055fe565` (after merging `origin/main@a8437401e`): `env -u CI TURBO_FORCE=true pnpm check --strict` passed in `102 s` (`repo checks: 4.7 s`, `Tasks: 17/17`, `@arcward/worldgen:test:browser: 23/23 files, 34/34 tests passed in 4.76 s`, `bundle-budget: passed`).
