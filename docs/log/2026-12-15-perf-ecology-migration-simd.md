# 2026-12-15 — Perf: Vectorize ecology migration WAT/WASM and optimize TS fallback (`#6731`)

Refs #5376  
Closes #6731

## Summary

Applied `ALGO_TS_FIRST` optimizations to `packages/worldgen/src/ecology/migration.ts` and vectorized `packages/worldgen/src/ecology/migration-wasm/migration-kernel.wat` with WebAssembly fixed-width 128-bit SIMD (`101` SIMD instructions in `wasm2wat`, `0` Relaxed SIMD, `0` imports, `3,467 B <= 4,096 B` vs `3,720 B` baseline) while preserving `0-ULP` bit-exact IEEE-754 parity (`Object.is`) across all `migration-wasm` tests and keeping static `(memory 6 6)` (`384 KiB` for `2,048 x 32` layout) with `createWasmIdleController` idle release (`384 KiB -> 0 B`).

## Files Changed

- `packages/worldgen/src/ecology/migration.ts` (`647` LOC <= `651` LOC allowlist):
  - Hoisted 5-cell stencil `(temp, wet, dmgFactor)` calculations outside the 32-species loop in `evalFlowAtCell` via `setStencilEnv` and `suitK`, eliminating `~160` redundant clamp/env recomputations per cell.
  - Precomputed cell `cellForageIndex` once across all `cellCount` cells in `listActiveMigrationCorridors` TS fallback (`tsForageScratch`) instead of 5x per cell.
  - Deduplicated empty-flow initialization into `zeroFlow`.
- `packages/worldgen/src/ecology/migration-wasm/migration-kernel.wat`, `migration-kernel.wasm`, `bytes.ts` (`3,467 B <= 4,096 B`, `-253 B` smaller than baseline):
  - Vectorized `$cellForage` (`i16x8` + `v128.and` + `i32x4.extadd_pairwise_i16x8_u` + `i32x4.add`) over prebuilt 64-byte `forageMask` (`role === 0 || 7`), matching sequential `u16 * 2^-16` sums bit-for-bit.
  - Pre-filtered `activeSlots[32]` once per call (`habitatFilterId` & `mob > 0.001`) so `scanCorridors` skips inactive slots across all 2,048 cells.
  - Preloaded 5-cell `(t, w, d)` stencil environment in contiguous `env[864..983]` and replaced scalar neighbor suitabilities & gradients with paired `f64x2` suitability (`W,E` & `S,N`), `i8x16.shuffle` + `f64x2.sub` (`sDiff`), `f64x2` weighted `grad`/`vec` accumulation, and `v128.store` normalized `(dirS, dirU)`.
  - Tightened memory footprint analysis: full `2,048 x 32` layout (`gridCurrent` 128 KiB + `gridSuitQ16` 128 KiB + `forageCache` 16 KiB + `outCorridors[2048]` 96 KiB + tables 16 KiB = `384 KiB`) fills all 6 static pages; `createWasmIdleController` (`disposeMigrationWasmInstance`) drops active WASM instance RAM to `0 B` when idle while retaining the compiled `WebAssembly.Module`.
- `packages/worldgen/src/ecology/migration-wasm/wasm.test.ts`:
  - Added assertions for fixed-width `0xfd` SIMD presence, zero `relaxed_*` opcodes, and `disposeMigrationWasmInstance()` idle release + re-instantiation.

## Pure-Node Benchmark (Vite SSR, 9-round median)

Measured against `origin/main@fa5ab55cc` (`migration-kernel.wasm`: `3,720 B`, `0` SIMD):

| Case | Baseline TS | Opt TS | Baseline WASM | SIMD WASM | Opt WASM vs Base TS | Opt WASM vs Base WASM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `sample512` (468 cells, 32 sp) | `7.21 us` | `4.39 us` | `1.51 us` | `1.34 us` | **5.38x** | **1.13x** |
| `scan512` (468 cells, 32 sp) | `5.063 ms` | `2.296 ms` | `0.380 ms` | `0.242 ms` | **20.92x** | **1.57x** |
| `scan2048` (1,860 cells, 32 sp) | `21.106 ms` | `9.060 ms` | `1.726 ms` | `1.109 ms` | **19.03x** | **1.56x** |
| `scanOptB1024` (1,000 cells, 32 sp, land) | `3.930 ms` | `1.895 ms` | `0.312 ms` | `0.212 ms` | **18.54x** | **1.47x** |

- `migration.test.ts` (`sampleMigrationFlowInto` budget): `0.0121 ms` -> **`0.0096 ms` raw (`0.0076 ms` norm)** vs `0.5 ms` budget.
- `migration-wasm/wasm.test.ts` (`512` grid): `WASM=1.061 us vs TS=5.459 us (5.15x)`; `scan(512): WASM=0.2531 ms vs TS=2.0935 ms (8.27x)`.

## Verification (Stage-1, Off-GPU)

- `node packages/worldgen/src/ecology/migration-wasm/build.ts --check` — passed (`3,468 B <= 4,096 B` with `else-if` `$gradU` rim clamp on `b675b94a1`)
- `pnpm --filter @arcward/worldgen exec vitest run src/ecology/migration.test.ts src/ecology/migration-wasm/wasm.test.ts src/ecology/ecology.test.ts src/ecology/wasm.test.ts` — `4/4` files (`27/27` tests) passed (`0-ULP` parity)
- `pnpm --filter @arcward/tool-check exec vitest run src/wasm-simd-fallback.test.ts` — `2/2` tests passed
- `env -u CI pnpm check --strict --browser=none` — passed on `b675b94a1` in `94 s` (`180 passed | 1 skipped` worldgen Node tests), and on merged `origin/main@d8a517d99` (`c967f6185`) in `40 s`.

## Verification (Stage-2, With Chromium)

- `env -u CI pnpm check --strict` (on code commit `c967f6185`, `MAIN_AHEAD_BY=0` vs `origin/main@d8a517d99`):
  - `pnpm check passed on c967f6185 in 13 s` (`repo checks: passed in 4.5 s`, `@arcward/worldgen:test:browser`: `23/23` files / `34/34` tests passed in `3.53 s`, `bundle-budget: passed`).
- `Workers Builds: arcward` — passed (`59s`) on `c967f6185`.
