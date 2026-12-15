# 2026-12-15 — Perf: Fixed-Width SIMD for `alpine-fjord-kernel.wat` & `oneill-kernel.wat` (`#6734`, `Refs #5376`)

## Goal
Vectorize both `packages/worldgen/src/generators/alpine-fjord-wasm/alpine-fjord-kernel.wat` (`2,698 B`, `0` SIMD) and `packages/worldgen/src/generators/wasm/oneill-kernel.wat` (`3,391 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), tighten static linear memory bounds / idle disposal (`createWasmIdleController`), and preserve `0-ULP` height & material parity across all generator and golden tests.

## Baseline (`origin/main`)
- `alpine-fjord-kernel.wasm`: `2,698 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `oneill-kernel.wasm`: `3,391 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- Measuring baseline `tile-L0` / `tile-L6` timings next.
