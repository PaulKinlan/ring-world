# 2026-12-16 — Perf: Fixed-Width SIMD for `redwood-calderas`, `badlands-hoodoos`, and `mesa-buttes` WAT Kernels (`#6744`, `Refs #5376`)

## Goal
Vectorize `redwood-calderas-kernel.wat` (`3,611 B`, `0` SIMD), `badlands-hoodoos-kernel.wat` (`3,701 B`, `0` SIMD), and `mesa-buttes-kernel.wat` (`3,767 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), wire deterministic `createWasmIdleController` idle disposal (`0` `Date.now()`) & static linear memory bounds, and preserve exact `0-ULP` height & material parity across all generator and golden tests.

## Baseline (`origin/main`)
- `redwood-calderas-kernel.wasm`: `3,611 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `badlands-hoodoos-kernel.wasm`: `3,701 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `mesa-buttes-kernel.wasm`: `3,767 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- Measuring baseline TS vs scalar WASM `L0` / `L6` timings next.
