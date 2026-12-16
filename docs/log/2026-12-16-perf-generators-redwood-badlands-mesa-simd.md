# 2026-12-16 — Perf: Fixed-Width SIMD for `redwood-calderas`, `badlands-hoodoos`, and `mesa-buttes` WAT Kernels (`#6744`, `Refs #5376`)

## Goal
Vectorize `redwood-calderas-kernel.wat` (`3,611 B`, `0` SIMD), `badlands-hoodoos-kernel.wat` (`3,701 B`, `0` SIMD), and `mesa-buttes-kernel.wat` (`3,767 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), wire deterministic `createWasmIdleController` idle disposal (`0` `Date.now()`) & static linear memory bounds, and preserve exact `0-ULP` height & material parity across all generator and golden tests.

## Baseline (`origin/main`)
- `redwood-calderas-kernel.wasm`: `3,611 B <= 4,096 B`, `0` SIMD ops, `0` imports; L0 tile `wasm=0.294 ms (norm=0.219 ms) vs ts=6.219 ms (~21.2x)`; isolated kernel `L0=0.2954 ms`, `L6=0.1473 ms`.
- `badlands-hoodoos-kernel.wasm`: `3,701 B <= 4,096 B`, `0` SIMD ops, `0` imports; L0 tile `wasm=0.458 ms (norm=0.437 ms) vs ts=6.056 ms (~13.2x)`; isolated kernel `L0=0.5730 ms`, `L6=0.2630 ms`.
- `mesa-buttes-kernel.wasm`: `3,767 B <= 4,096 B`, `0` SIMD ops, `0` imports; L0 tile `wasm=0.332 ms (norm=0.332 ms) vs ts=10.129 ms (~30.5x)`; isolated kernel `L0=0.2432 ms`, `L6=0.0974 ms`.

## Changes
1. **Fixed-width WASM SIMD kernels (`0` Relaxed SIMD, `0` imports, static 2-page memory, `<= 4,096 B`)**:
   - Vectorized `$gIdx4` 4-corner xxHash gradient offset calculation (`i32x4`) across all three `.wat` modules (`redwood-calderas-kernel.wat`, `badlands-hoodoos-kernel.wat`, `mesa-buttes-kernel.wat`).
   - Replaced scalar `$accumField` inner octave column loops with 2-column paired `f64x2` SIMD (`$tx2`, `$sx2`, `$u2`, `$v2`, `$amp2`, `$n2`, `v128.load` / `v128.store`, and `f64x2` ridged shaping), unified `tx`/`u`/`fxI`/`x1I` SoA prep tables, and `f64x2` `$normLp` normalization/clamping.
   - Factored `$perlinCell4` in `redwood-calderas-kernel.wat` and `badlands-hoodoos-kernel.wat` using `$gIdx4`, keeping binary sizes strictly within `4,096 B`.
   - Regenerated committed `.wasm` binaries and `bytes.ts` via `build.ts` and verified `build.ts --check` across all three generators.
2. **Deterministic idle disposal (`createWasmIdleController`, `1,000 ms`, `0` `Date.now()`)**:
   - Wired `createWasmIdleController` into `runtime.ts` for `redwood-calderas-wasm`, `badlands-hoodoos-wasm`, and `mesa-buttes-wasm`, exporting `dispose*Wasm()` and `get*WasmMemoryBytesForTest()`, touching the controller on runtime lookup and after `eval*Tile()`, and clearing timers in `reset*WasmForTest()`.
3. **Differential parity, SIMD invariants, and idle lifecycle tests**:
   - Extended all three `wasm.test.ts` files with fixed-width SIMD presence assertions, zero-Relaxed-SIMD checks, zero `Date.now()` checks, static `(memory (export "mem") 2 2)` / zero `memory.grow` checks, and `vi.useFakeTimers()` 1,000 ms idle release (`131,072 B -> 0 B`) + `0-ULP` re-instantiation parity tests.

## After Measurements (`wasm-objdump -d`, Vitest `measureBudget`, and isolated kernel timings)

| Kernel | Size (`B`) | Fixed SIMD ops | Relaxed SIMD | Imports | Max `.ts` LOC | Vitest L0 BEFORE -> AFTER (norm) | Isolated kernel BEFORE -> AFTER (`L0` / `L6`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `redwood-calderas` | `4,071 <= 4,096` | `89` | `0` | `0` | `455 <= 600` | `0.294 ms` (`0.219 ms`) -> `0.208 ms` (`0.206 ms`, `~28.6x` vs TS) | `0.2954 -> 0.2880 ms` (`1.03x`) / `0.1473 -> 0.1342 ms` (`1.10x`) |
| `badlands-hoodoos` | `4,091 <= 4,096` | `86` | `0` | `0` | `426 <= 600` | `0.458 ms` (`0.437 ms`) -> `0.223 ms` (`0.223 ms`, `~24.6x` vs TS) | `0.5730 -> 0.3466 ms` (`1.65x`) / `0.2630 -> 0.1772 ms` (`1.48x`) |
| `mesa-buttes` | `4,064 <= 4,096` | `95` | `0` | `0` | `429 <= 600` | `0.332 ms` (`0.332 ms`) -> `0.166 ms` (`0.166 ms`, `~51.7x` vs TS) | `0.2432 -> 0.2160 ms` (`1.13x`) / `0.0974 -> 0.0898 ms` (`1.08x`) |

Note on isolated kernel vs Vitest L0 speedup: the synthetic isolated micro-benchmark uses `0.17` column strides (hitting few `isPair` adjacent cell pairs), whereas realistic ring worldgen coordinates in Vitest pair columns across `isPair` and exercise full `f64x2` throughput (`1.41x–2.05x` faster L0 tile execution vs baseline scalar WASM).

## Checks
- `biome check --write` on `redwood-calderas-wasm`, `badlands-hoodoos-wasm`, `mesa-buttes-wasm`: 12 files checked cleanly.
- `node .../<gen>-wasm/build.ts --check`: passed for all 3 kernels (`4,071 B`, `4,091 B`, `4,064 B`).
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/redwood-calderas-wasm/wasm.test.ts src/generators/badlands-hoodoos-wasm/wasm.test.ts src/generators/mesa-buttes-wasm/wasm.test.ts`: 3/3 test files, 16/16 tests passed (`0-ULP` height & material parity, idle memory release `131,072 B -> 0 B`, Rule-9 budgets).
- `pnpm --filter @arcward/tool-check test`: 31/31 test files, 233/233 tests passed.
