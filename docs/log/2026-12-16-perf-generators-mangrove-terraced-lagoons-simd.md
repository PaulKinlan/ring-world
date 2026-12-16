# Perf log: vectorize mangrove-deltas, terraced-garden, and glacial-lagoons WAT/WASM kernels with fixed-width SIMD and wire idle memory disposal (Refs #6742, #5376)

- **Date:** 2026-12-16
- **Issue:** #6742 (`Refs #5376`)
- **Branch:** `antigravity/perf-generators-mangrove-terraced-lagoons-simd`
- **Owner:** `[antigravity worker]`

## Scope

Owned files:
- `packages/worldgen/src/generators/mangrove-deltas-wasm/**`
- `packages/worldgen/src/generators/terraced-garden-wasm/**`
- `packages/worldgen/src/generators/glacial-lagoons-wasm/**`
- `docs/log/2026-12-16-perf-generators-mangrove-terraced-lagoons-simd.md`

## What changed

1. **Fixed-width 128-bit WebAssembly SIMD vectorization (`i32x4`, `f64x2`, `f32x4`):**
   - `mangrove-deltas-kernel.wat` (`2,835 B -> 4,032 B`, `218` `v128` ops via `wasm-objdump -d`, `0` Relaxed SIMD, `0` imports): added `$hash4GradMix` (`i32x4` 4-corner xxHash32 avalanche), `$smoothstep2` (`f64x2`), cell-span grouped `$evalNoiseRow` (`f64x2` pair streams across columns reusing `COL_FPAIR`, `COL_TX`, `COL_SX`, `COL_U`, `COL_SPAN_END`), `f64x2` `$normPairLp` normalization, and unified `f64x2` pixel composition + `f32x4.demote_f64x2_zero` stores across `67x67` samples with scalar lane-0/1 branching kept to `65x65` material classification.
   - `terraced-garden-kernel.wat` (`2,899 B -> 3,790 B`, `198` `v128` ops via `wasm-objdump -d`, `0` Relaxed SIMD, `0` imports): added `$hash4GradMix` (`i32x4`), `$smoothstep2` (`f64x2`), cell-span grouped `f64x2` pair evaluation and normalization in `$accumFbm`, and unified `f64x2` `col=0..66 step 2` row composition with branchless `v128.bitselect` for the orchard sink and square landing terrace, `f32x4.demote_f64x2_zero` stores, and `$classifyTerracedMat`.
   - `glacial-lagoons-kernel.wat` (`2,931 B -> 3,996 B`, `209` `v128` ops via `wasm-objdump -d`, `0` Relaxed SIMD, `0` imports): added `$hash4GradMix` (`i32x4`), `$smoothstep2` (`f64x2`), cell-span grouped `$evalNoiseRow` + `$accumField` (`f64x2` pair normalization + `ROW_BROAD` reuse of `COL_FPAIR` for `h0Broad`), unified `f64x2` pixel composition + `f32x4.demote_f64x2_zero` stores, and `$classifyLagoonsMat`.
   - Rebuilt committed `.wasm` and `bytes.ts` artifacts via each directory's `build.ts` and verified with `build.ts --check`.
2. **Idle instance disposal and tight static linear memory bounds:**
   - Wired `createWasmIdleController` (`1,000 ms` default timeout, `.unref()`, zero `Date.now()`) in `mangrove-deltas-wasm/runtime.ts`, `terraced-garden-wasm/runtime.ts`, and `glacial-lagoons-wasm/runtime.ts`, exporting `disposeMangroveDeltasWasmInstance()`, `disposeTerracedGardenWasmInstance()`, and `disposeGlacialLagoonsWasmInstance()`, clearing timers on test reset, and calling `touch()` after each tile evaluation.
   - Static `(memory (export "mem") 2 2)` (`131,072 B`, zero `memory.grow`) retained in all 3 kernels; `0 B` retained cached WASM instance after explicit disposal or `1,000 ms` idle timeout.
3. **Differential & SIMD verification tests:**
   - Updated all 3 `wasm.test.ts` suites to assert fixed-width SIMD opcodes in `.wat`, `0xfd` opcode prefix presence in `.wasm`, `0` Relaxed SIMD opcodes, zero `Date.now()` in `runtime.ts`, `RangeError` on `mem.grow(1)`, and `1,000 ms` fake-timer idle + explicit disposal re-instantiation with `0-ULP` parity.

## Measurements

### Binary size, SIMD opcode counts & memory bounds
| Kernel | Baseline bytes | SIMD bytes | `<= 4,096 B` | `wasm-objdump -d` v128 ops | Relaxed SIMD | Static memory |
| --- | ---: | ---: | --- | ---: | ---: | --- |
| `mangrove-deltas-kernel.wasm` | `2,835 B` | `4,032 B` | PASS | `218` | `0` | `2/2` pages (`131,072 B` -> `0 B` idle) |
| `terraced-garden-kernel.wasm` | `2,899 B` | `3,790 B` | PASS | `198` | `0` | `2/2` pages (`131,072 B` -> `0 B` idle) |
| `glacial-lagoons-kernel.wasm` | `2,931 B` | `3,996 B` | PASS | `209` | `0` | `2/2` pages (`131,072 B` -> `0 B` idle) |

### Vite SSR pure-Node 9-round median tile timings (`bishop` preset; L0 `(0, 3, 0)`, L6 `(6, 0, 0)`)
| Generator | Tile | Pure TS | Scalar WASM baseline | Fixed-width SIMD WASM | WASM speedup vs scalar | Speedup vs TS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `mangrove-deltas-v1` | `L0` | `5.413 ms` | `0.228 ms` (`24.8x`) | `0.121 ms` | `1.88x` | `44.6x` |
| `mangrove-deltas-v1` | `L6` | `5.587 ms` | `0.248 ms` (`22.7x`) | `0.103 ms` | `2.41x` | `54.0x` |
| `terraced-garden-v1` | `L0` | `7.551 ms` | `0.164 ms` (`48.4x`) | `0.127 ms` | `1.29x` | `59.3x` |
| `terraced-garden-v1` | `L6` | `5.032 ms` | `0.113 ms` (`44.3x`) | `0.100 ms` | `1.13x` | `50.2x` |
| `glacial-lagoons-v1` | `L0` | `5.367 ms` | `0.251 ms` (`22.3x`) | `0.126 ms` | `1.99x` | `42.5x` |
| `glacial-lagoons-v1` | `L6` | `5.319 ms` | `0.262 ms` (`20.9x`) | `0.109 ms` | `2.40x` | `48.9x` |

### `@arcward/perfkit` `measureBudget` (`wasm.test.ts` on `bishop`/`small` L0)
- `mangrove-deltas-wasm`: `wasm=0.096 ms (norm=0.082 ms, factor=1.18)` vs `ts=5.618 ms (~58.2x)`, `normalisedMs < 200` PASS
- `terraced-garden-wasm`: `wasm=0.133 ms (norm=0.133 ms, factor=1.00)` vs `ts=7.847 ms (~58.9x)`, `normalisedMs < 200` PASS
- `glacial-lagoons-wasm`: `wasm=0.102 ms (norm=0.091 ms, factor=1.18)` vs `ts=5.387 ms (~52.7x)`, `normalisedMs < 200` PASS

## Stage-1 off-GPU checks (0 Chromium)
- `build.ts --check` passed on all 3 kernels (`4,032 B`, `3,790 B`, `3,996 B`).
- `biome check` passed (`6` touched files).
- `vitest run --project node` on the 3 `wasm.test.ts` files + `volume/wasm-simd.test.ts`: `4/4` files, `20/20` tests passed (`0-ULP` height & exact material parity).
- `pnpm --filter @arcward/worldgen test:node`: `180 passed | 1 skipped (181)` files, `1030 passed | 1 skipped (1031)` tests (`src/overview/picture.test.ts` skipped in Node-only project).
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` passed on `4e07f5960` in `98 s`.

## Stage-2 full verification (`[chromium-slot]`)
- Merged latest `origin/main` (`8f2038ece`) -> `85c7af9f4` (`0` behind `origin/main`).
- Full uncached `env -u CI TURBO_FORCE=true pnpm check --strict` passed on `85c7af9f4` in `94 s`:
  - `repo checks: passed in 4.8 s`
  - `Tasks: 17/17` (`0 cached`)
  - `@arcward/worldgen:test:browser`: `23/23` files, `34/34` tests passed in `3.79 s` (`4.8 s` task total).
  - Exact-head docs-only `env -u CI pnpm check --strict` receipt recorded on `PR #6746`.
