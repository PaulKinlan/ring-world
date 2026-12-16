# 2026-12-16 — Perf: Fixed-Width SIMD & Idle Disposal for Fauna `batch-kernel.wat` (`#6752`, `Refs #5376`)

## Goal
Vectorize `packages/render/src/fauna/wasm/batch-kernel.wat` (`2,451 B`, `0` SIMD ops) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), tighten linear memory bounds `(memory 4 512)`, wire `createWasmIdleController` (`RENDER_WASM_TIER1_IDLE_MS`) + `disposeFaunaWasmInstance()`, preserve exact parity against `packFaunaBatchIntoTs`, and benchmark `1,024` and `4,096` fauna batches.

## Baseline (`origin/main`)
- Measuring baseline `batch-kernel.wasm` size, SIMD ops, and `1,024` / `4,096` fauna batch timings next.
