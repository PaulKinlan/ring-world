# Session Log — 2026-12-16 (`perf-generators-salt-braided-simd`, Issue #6749)

- **Role:** `[antigravity worker]`
- **Branch:** `antigravity/perf-generators-salt-braided-simd`
- **Issue:** `#6749` (`Refs #5376`, Batch 8A — generators 21–22 of 24)
- **Owned files:**
  - `packages/worldgen/src/generators/salt-flats-wasm/**`
  - `packages/worldgen/src/generators/braided-delta-wasm/**`
  - `docs/log/2026-12-16-perf-generators-salt-braided-simd.md`

## Summary of Changes

1. **`salt-flats-kernel.wat` Fixed-Width WASM SIMD vectorization (`4,020 B -> 4,096 B <= 4,096 B`):**
   - Replaced scalar `$gDot` / `$sampleNoise` / `$clamp01` with SoA column preparation (`COL_HPAIR@9792`, `COL_TX@10336`, `COL_U@10880`) and span-cached `$evalPerlinRowSpan` using fixed-width `v128` (`i32x4` hash mixing + `v128.load64_splat` gradient loads + `f64x2` two-column bilinear noise & ridged-noise evaluation + single-loop `isPair` store with `v128.load64_zero` tail handling).
   - Consolidated `$evalRidgeField` to call 1-octave `$accumFbm` into `BUF_C@83904` plus `$evalPerlinRowSpan(..., isRidged=1)` into `WORK_X@8704`, reused `ROW_MACRO_Y * 0.5` for `uNorm`, and merged `$dsin`/`$dcos` into `$dtrig(x, isSin)`.
   - Rebuilt `salt-flats-kernel.wasm` and `bytes.ts` via `build.ts` (`--check` verified).
2. **`braided-delta-kernel.wat` Fixed-Width WASM SIMD vectorization (`4,032 B -> 4,065 B <= 4,096 B`):**
   - Replaced scalar `$gIdx` with `i32x4` `$hash4GradMix` (`f64x2` two-column gradient dot & trilinear/bilinear interpolation inside `$accumField` with `COL_HPAIR@9792`, `COL_TX@10336`, `COL_U@8160`, `v128.load64_splat`, and single-loop `isPair` + `v128.load64_zero` tail).
   - Merged `$dsin`/`$dcos` into `$dtrig(x, isSin)`.
   - Rebuilt `braided-delta-kernel.wasm` and `bytes.ts` via `build.ts` (`--check` verified).
3. **Bounded memory & deterministic idle disposal (`runtime.ts`, `wasm.test.ts`):**
   - Wired `createWasmIdleController` in both `packages/worldgen/src/generators/salt-flats-wasm/runtime.ts` (`runtimeLoadAttempted = false` + `cachedRuntime = null` on dispose so re-instantiation succeeds cleanly) and `packages/worldgen/src/generators/braided-delta-wasm/runtime.ts`.
   - Exported `disposeSaltFlatsWasmInstance` / `getSaltFlatsWasmMemoryBytesForTest` and `disposeBraidedDeltaWasmInstance` / `getBraidedDeltaWasmMemoryBytesForTest`.
   - Added fake-timer 1s idle disposal + 0-ULP re-instantiation parity tests, static 2-page (`131,072 B`) `mem.grow(1)` `RangeError` bounds tests, and `L6` `@arcward/perfkit` `measureBudget` tests (`normalisedMs < 20`, zero ratio assertions).

## WASM Binary & Opcode Audit (`wasm-objdump -d / -x`)

| Kernel | Baseline Bytes | SIMD Bytes | SIMD Opcodes | Relaxed SIMD | Imports | `memory.grow` | Max Memory |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `salt-flats-kernel.wasm` | 4,020 B | 4,096 B | 80 | 0 | 0 | 0 | 2 pages (131,072 B) |
| `braided-delta-kernel.wasm` | 4,032 B | 4,065 B | 74 | 0 | 0 | 0 | 2 pages (131,072 B) |

## Benchmarks

Measured before and after edits in isolated Node/Vite SSR runs against `presets.small` using `@arcward/perfkit` `measureBudget` (`rounds: 5, warmups: 2` for WASM; `rounds: 3, warmups: 1` for TS) plus 200-tile steady-state averages (after 20 warmups):

| Generator & Level | Baseline WASM (`measureBudget` / steady) | SIMD WASM (`measureBudget` / steady) | Pure TS | Speedup vs Baseline WASM | Speedup vs Pure TS |
| --- | --- | --- | --- | ---: | ---: |
| `salt-flats-v1` L0 (`ts=5, tu=1`) | 0.524 ms (`norm=0.524 ms`) / 0.4108 ms | 0.225 ms (`norm=0.225 ms`) / 0.2067 ms | 9.680 ms | ~2.33x (`~1.99x` steady) | ~43.10x |
| `salt-flats-v1` L6 (`ts=0, tu=0`) | 0.302 ms (`norm=0.302 ms`) / 0.3191 ms | 0.176 ms (`norm=0.176 ms`) / 0.1728 ms | 7.612 ms | ~1.72x (`~1.85x` steady) | ~43.29x |
| `braided-delta-v1` L0 (`ts=14, tu=0`) | 0.575 ms (`norm=0.575 ms`) / 0.5521 ms | 0.237 ms (`norm=0.237 ms`) / 0.1819 ms | 7.862 ms | ~2.43x (`~3.04x` steady) | ~33.15x |
| `braided-delta-v1` L6 (`ts=0, tu=0`) | 0.354 ms (`norm=0.354 ms`) / 0.3751 ms | 0.157 ms (`norm=0.157 ms`) / 0.1463 ms | 5.609 ms | ~2.25x (`~2.56x` steady) | ~35.63x |

Also observed in `vitest run --project node` (`salt-flats-wasm/wasm.test.ts` and `braided-delta-wasm/wasm.test.ts`):
- `[salt-flats-wasm] L0 tile: wasm=0.233 ms (norm=0.149 ms, factor=1.60) vs ts=9.888 ms (~42.5x info; real budget 2 ms, Rule-9 10x cap 20 ms)`
- `[braided-delta-wasm] L0 tile: wasm=0.182 ms (norm=0.182 ms, factor=1.00) vs ts=7.716 ms (~42.5x info; real budget 2 ms, Rule-9 10x cap 20 ms)`

## Checks

- `vitest run --project node src/generators/salt-flats-wasm/wasm.test.ts src/generators/braided-delta-wasm/wasm.test.ts src/wasm-memory-bounds.test.ts src/wasm-idle.test.ts` — 4 test files, 22 tests passed (0-ULP parity on open rings and closed cylinders including non-PoT L7, idle disposal + re-instantiation, static 2-page bounds, L0 & L6 budgets).
- `pnpm exec biome check packages/worldgen/src/generators/salt-flats-wasm packages/worldgen/src/generators/braided-delta-wasm` — clean.
- File LOC: all `.ts` files under both generator directories `<= 435` LOC (max limit `600`).
