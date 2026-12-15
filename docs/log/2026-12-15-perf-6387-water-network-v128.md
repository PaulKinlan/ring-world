# 2026-12-15 perf(#6387): vectorize water network `network-kernel.wat` `siteHash` & `3x3` Voronoi with `v128` SIMD

## Summary
- Added `v128` SIMD primitives in `packages/worldgen/src/water/network/wasm/network-kernel.wat` (`network-kernel.wasm` = `4,084 B <= 4,096 B` synchronous compilation cap, `bytes.ts` regenerated cleanly via `node src/water/network/wasm/build.ts`):
  - `$hash2_x4` (`i32x4` vectorized two-lane xxHash32 lattice hash bit-identical to `$hash2`),
  - `$d2Pair` (`f64x2` squared Euclidean distance evaluator for pairs of Voronoi sites),
  - Vectorized `nearestCell` over all 9 cells in the 3x3 neighbourhood using `$hash2_x4` + `$d2Pair` with fast single-division `$wrapX` when `period >= 3` and exact fallback when `period < 3`, preserving strict `<` row-major comparison order (`0-ULP` parity),
  - Vectorized row-wise `$onlyPairNearestR2` (`$hash2_x4` + `$d2Pair` + `v128.andnot` / `i64x2.extend_low_i32x4_s` sign-extended exclusion mask with row early-exit), and eliminated redundant `$wrapX` integer divisions and duplicate `$siteHash` evaluations in `neighboursOf`.
- Expanded `packages/worldgen/src/water/network/wasm/wasm.test.ts` to assert `$hash2_x4` / `$d2Pair` `i32x4.` + `f64x2.` instructions in `network-kernel.wat`, non-midpoint `onlyPairNearest` parity (`d2(B) < r2`), and `0-ULP` parity for narrow `period < 3` fallback.

## Measurements
- Compiled binary size: `network-kernel.wasm = 4,084 B` (`<= 4,096 B`), `flood-kernel.wasm = 3,984 B` (`<= 4,096 B`).
- Steady-state TurboFan microbenchmarks vs `origin/main` (`seed=1234567`, `period=64`, `100k` `nearestCell` warmup / `20k` `neighboursOf` warmup):
  - `neighboursOf` (`20,000` calls): `10.19 ms -> 7.68 ms` (`-24.6%` latency, `1.33x` speedup)
  - `nearestCell` (`500,000` calls): `33.45 ms -> 31.65 ms` (`-5.4%` latency)
  - `wasm.test.ts` Rule-9 budget: `neighboursOf(96): WASM=0.080ms vs TS=1.037ms (12.89x)`
- Parity & water suite (`vitest run --project node src/water/network/wasm/wasm.test.ts src/water/network/golden.test.ts`): `wasm.test.ts` `5/5`, `golden.test.ts` `1/1` (`15/15` ring cases bit-exact).
- `water.bench.ts --project 'node (bench)'`:
  - Baseline `waterNetwork(small) wasm = 1819.6 us` (`1.82 ms`) -> Post `1910.9 us` (`min 1.744 ms`, `±4.54%` variance; end-to-end `waterNetwork(small)` time is dominated by `flood-kernel.wasm` + JS tree/lake construction because `provinceNode` memoizes province graph queries).
- Stage 1 off-GPU `pnpm check --strict --browser=none`: pending run.
- Stage 2 GPU/browser `pnpm check --strict`: pending `[chromium-slot GRANTED]`.
