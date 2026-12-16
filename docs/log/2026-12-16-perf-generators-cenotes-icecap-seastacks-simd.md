# 2026-12-16 — Perf: Fixed-Width SIMD for `limestone-cenotes`, `glacial-icecap`, and `sea-stacks` WAT Kernels (`#6740`, `Refs #5376`)

## Goal
Vectorize `limestone-cenotes-kernel.wat` (`2,689 B`, `0` SIMD), `glacial-icecap-kernel.wat` (`2,770 B`, `0` SIMD), and `sea-stacks-kernel.wat` (`2,796 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), wire deterministic `createWasmIdleController` idle disposal (`0` `Date.now()`) & static linear memory bounds (`2` pages = `131,072 B -> 0 B`), and preserve exact `0-ULP` height & material parity across all generator and golden tests.

## Changes
1. **`limestone-cenotes-wasm/limestone-cenotes-kernel.wat`** (`2,689 B -> 3,530 B <= 4,096 B`, `89` fixed-width SIMD ops via `wasm-objdump -d`, `0` Relaxed SIMD, `0` imports, static `2` pages = `131,072 B`):
   - Added 4-lane `i32x4` `$gIdx4` computing `[i00, i10, i01, i11]` gradient byte offsets in parallel per cell change.
   - Replaced 32 B AoS `COL_PREP[67]` with SoA `PREP_HX0`, `PREP_HX1`, `PREP_TX`, `PREP_U`, `PREP_FXI`, `PREP_X1I`, paired 2-column `f64x2` evaluation in `$accumField`, and 2-wide `f64x2` `$normLp` normalization/clamping.
   - Replaced uncached per-cell `$perlinCell` in `evalLimestoneCenotesTile` (`pitField`) with `$gIdx4` + 4-corner gradient caching (`$hasPrev` across consecutive matching `fxI`/`x1I` columns).
2. **`glacial-icecap-wasm/glacial-icecap-kernel.wat`** (`2,770 B -> 3,261 B <= 4,096 B`, `79` fixed-width SIMD ops via `wasm-objdump -d`, `0` Relaxed SIMD, `0` imports, static `2` pages = `131,072 B`):
   - Added 4-lane `i32x4` `$gIdx4`, SoA `PREP_HX0`/`PREP_HX1`/`PREP_TX`/`PREP_SX`/`PREP_U` layout, paired 2-column `f64x2` noise evaluation in `$accumField`, and 2-wide `f64x2` `$normLp` normalization/clamping.
3. **`sea-stacks-wasm/sea-stacks-kernel.wat`** (`2,796 B -> 3,643 B <= 4,096 B`, `89` fixed-width SIMD ops via `wasm-objdump -d`, `0` Relaxed SIMD, `0` imports, static `2` pages = `131,072 B`):
   - Added 4-lane `i32x4` `$gIdx4`, SoA `PREP_*` arrays, paired 2-column `f64x2` evaluation in `$accumField`, 2-wide `f64x2` `$normLp`, and `$gIdx4` + 4-corner gradient caching for `broadFbm` inside `evalSeaStacksTile`.
4. **Runtimes & Tests (`runtime.ts`, `wasm.test.ts` across all 3 directories):**
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, zero `Date.now()`, `dispose*Wasm()`, `get*WasmMemoryBytesForTest()`, resetting `runtimeLoadAttempted` on idle disposal in cenotes/sea-stacks for clean re-instantiation).
   - Added assertions for fixed-width SIMD opcodes, zero Relaxed SIMD, zero `Date.now()`, `build.ts --check`, and `vi.useFakeTimers()` idle release (`131,072 B -> 0 B`) with `0-ULP` re-instantiation parity.

## Measurements (Node / Vitest)

| Biome / Kernel | Before (`origin/main`) | After | Delta / Note |
| --- | --- | --- | --- |
| `limestone-cenotes-kernel.wasm` | `2,689 B` (`0` SIMD) | `3,530 B <= 4,096 B` (`89` SIMD, `0` Relaxed) | Static `2` pages (`131,072 B -> 0 B` idle) |
| `limestone-cenotes-v1` L0 (`measureBudget`) | `0.212 ms` (`~26.7x` vs TS) | `0.103 ms` (`~54.2x` vs TS) | **`~2.06x` faster WASM L0**, `0-ULP` parity |
| `limestone-cenotes` isolated (`L0` / `L6`) | `0.2401 ms` / `0.3367 ms` | `0.1923 ms` / `0.2023 ms` | **`1.25x` L0 / `1.66x` L6 faster** |
| `glacial-icecap-kernel.wasm` | `2,770 B` (`0` SIMD) | `3,261 B <= 4,096 B` (`79` SIMD, `0` Relaxed) | Static `2` pages (`131,072 B -> 0 B` idle) |
| `glacial-icecap-v1` L0 (`measureBudget`) | `0.177 ms` (`~49.2x` vs TS) | `0.143 ms` (`~57.5x` vs TS) | **`~1.24x` faster WASM L0**, `0-ULP` parity |
| `glacial-icecap` isolated (`L0` / `L6`) | `0.1649 ms` / `0.1985 ms` | `0.1489 ms` / `0.1637 ms` | **`1.11x` L0 / `1.21x` L6 faster** |
| `sea-stacks-kernel.wasm` | `2,796 B` (`0` SIMD) | `3,643 B <= 4,096 B` (`89` SIMD, `0` Relaxed) | Static `2` pages (`131,072 B -> 0 B` idle) |
| `sea-stacks-v1` L0 (`measureBudget`) | `0.236 ms` (`~24.1x` vs TS) | `0.112 ms` (`~48.4x` vs TS) | **`~2.11x` faster WASM L0**, `0-ULP` parity |
| `sea-stacks` isolated (`L0` / `L6`) | `0.2907 ms` / `0.3613 ms` | `0.2026 ms` / `0.2123 ms` | **`1.43x` L0 / `1.70x` L6 faster** |

## Checks
- `node packages/worldgen/src/generators/{limestone-cenotes-wasm,glacial-icecap-wasm,sea-stacks-wasm}/build.ts --check`: passed (`3,530 B`, `3,261 B`, `3,643 B`).
- Stage-1 off-GPU check (`e8b3b1df6`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` passed in `83 s` (`17/17` Turbo tasks, `@arcward/worldgen:test:node` `180 passed | 1 skipped`, `bundle-budget: passed`); `Workers Builds: arcward` `completed/success` (`id=153034374618`).
- Stage-2 Chromium check (`d9eb3498b`, merged `origin/main@e7a1bf02d`): `env -u CI pnpm check --strict` passed in `91 s` (`@arcward/worldgen:test:browser`: `23/23` files, `34/34` tests in `2.93 s`; `repo checks: 4.6 s`; `bundle-budget: passed`).
