# 2026-12-15 — Perf: `tile-gully-lake-kernel.wat` fixed-width SIMD & linear RAM tightening (`#6720`, `Refs #5376`)

## Goal
Vectorize `packages/worldgen/src/water/carve/tile-wasm/tile-gully-lake-kernel.wat` (`3,994 B`, `0` SIMD, `(memory 4 4)` / `256 KiB`) using fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports) and tighten linear memory / idle lifecycle while preserving exact `0-ULP` IEEE-754 bit-exact parity with `streams.ts` & `valley.ts`.

## Baseline (`origin/main`)
- `tile-gully-lake-kernel.wasm`: `3,994 B` (`<= 4,096 B`), `0` SIMD ops, `0` imports, `(memory 4 4)` (`262,144 B` / `256 KiB`).
- `wasm.test.ts`:
  - `small`: `L0 river=0.314ms vs prior=0.920ms (2.93x)` | `L12=0.236ms vs prior=1.345ms (5.70x)`
  - `great`: `L0 river=0.521ms vs prior=2.658ms (5.11x)` | `L12=0.227ms vs prior=0.656ms (2.89x)`

## Changes
- Pending implementation in `packages/worldgen/src/water/carve/tile-wasm/**`.
