# Log: Fixed-Width `v128` SIMD in `light-kernel.wat` & `squaresParams` Caching (#6099)

- **Issue:** #6099 (`found`, `perf`, `size-M`)
- **Branch:** `antigravity/perf-6099-light-kernel-simd`

## Baseline & Goal
Measured on `origin/main` before edits using pure-Node `bench:logic` (`light`):
- Add Fixed-Width `v128` (`f64x2` / `f32x4`) SIMD to hot batch loops in `packages/light/src/wasm/light-kernel.wat` (no Relaxed SIMD, bounded linear memory).
- Hoist/cache per-ring `squaresParams` (ring-scoped / `WeakMap` or tiny bounded LRU so zero cross-ring retention) and optimize `lightUniforms` / `spectacle almanac` allocations while preserving strict numerical parity across all `@arcward/light` tests.

## Work in progress
- Starter log opened; capturing exact before baseline on `origin/main`, auditing `light-kernel.wat`, `wasm/batch.ts`, `squares.ts`, `light.ts`, and `spectacle.ts`.
