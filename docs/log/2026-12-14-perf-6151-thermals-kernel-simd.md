# 2026-12-14 — `perf(sim/thermals)`: Fixed-Width `v128` SIMD + Refresh/Evaluation Fast Paths (`#6151`)

- **Branch:** `antigravity/perf-6151-thermals-kernel-simd`
- **Issue:** `#6151`
- **Owner / Scope:** `packages/sim/src/thermals/**`, `docs/log/2026-12-14-perf-6151-thermals-kernel-simd.md`

## Baseline (`origin/main` / `sim-tick.bench.ts` before edits)

From Round-2 `sim-tick.bench.ts` (`25` auto-discovered `@arcward/sim` systems, `2000 us` budget):

| Scenario | Pure TS `thermals` (us/tick) | WASM `thermals` (us/tick) | Speedup | Share of Tick (TS) |
|---|---:|---:|---:|---:|
| `stationary` | 19.74 | 15.13 | 1.30x | 10.8% |
| `cruise-60mps` | 15.43 | 11.41 | 1.35x | 9.3% |
| `fast-flight-150mps` | 12.86 | 11.73 | 1.10x | 7.8% |
| `cell-boundary-crossing` | 73.05 | 64.16 | 1.14x | 28.2% |

Unit microbenchmarks (`packages/sim/src/thermals/wasm/wasm.test.ts` & `thermals.test.ts`):
- `scanRim24km`: WASM `2.03 us` vs TS `5.79 us` (`2.85x`)
- `113-col field`: WASM `2.80 us` vs TS `6.97 us` (`2.49x`)
- `thermals` steady-state field + glide: `3.39 us/tick`

## Investigation Plan

1. Profile exact sub-step breakdown of `thermals.tick` across `stationary`, `cruise-60mps`, and `cell-boundary-crossing` (`maybeRefreshColumns`, `safeGroundHeight`, `evaluateTerminatorThermal`, `evalThermalColumnsWasm`, `scanRimCascadeSide`).
2. Vectorize `packages/sim/src/thermals/wasm/thermals-kernel.wat` with Fixed-Width `v128` (`f64x2` / `i32x4`, `0` Relaxed SIMD, bounded `2..16` pages, `<= 4,096 B` binary).
3. Trim redundant per-tick work in `packages/sim/src/thermals/**` while preserving exact parity across all `@arcward/sim` thermals tests.
