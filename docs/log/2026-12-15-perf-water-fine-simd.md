# 2026-12-15 — Perf: `water/fine/wasm/fine-kernel.wat` fixed-width SIMD & RAM tightening (`#6728`, `Refs #5376`)

## Goal
Vectorize `packages/worldgen/src/water/fine/wasm/fine-kernel.wat` (`3,631 B`, `0` SIMD, `(memory 2 256)`) using fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), optimize `water/fine` TS paths, tighten linear memory page limits, and ensure deterministic idle disposal (`0 B` when idle) while preserving bit-exact parity across all `water/fine` and `water` tests.

## Baseline (`origin/main`)
- `fine-kernel.wasm`: `3,631 B <= 4,096 B`, `0` SIMD ops, `0` imports, `(memory (export "mem") 2 256)`.
- Measuring baseline TS vs scalar WASM timings next.
