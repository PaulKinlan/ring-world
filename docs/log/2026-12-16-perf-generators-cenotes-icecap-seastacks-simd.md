# 2026-12-16 — Perf: Fixed-Width SIMD for `limestone-cenotes`, `glacial-icecap`, and `sea-stacks` WAT Kernels (`#6740`, `Refs #5376`)

## Goal
Vectorize `limestone-cenotes-kernel.wat` (`2,689 B`, `0` SIMD), `glacial-icecap-kernel.wat` (`2,770 B`, `0` SIMD), and `sea-stacks-kernel.wat` (`2,796 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), wire/verify deterministic `createWasmIdleController` idle disposal (`0` `Date.now()`) & static linear memory bounds, and preserve exact `0-ULP` height & material parity across all generator and golden tests.

## Baseline (`origin/main`)
- `limestone-cenotes-kernel.wasm`: `2,689 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `glacial-icecap-kernel.wasm`: `2,770 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `sea-stacks-kernel.wasm`: `2,796 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- Measuring baseline TS vs scalar WASM `L0` / `L6` timings next.
