# 2026-12-16 — Perf: Fixed-Width SIMD for `pass2-prep-prov`, `pass2-gully`, and `pass2-filter-emit` (`#6761`, `Refs #5376`)

## Goal
Vectorize `pass2-prep-prov.wat` (`3,491 B`, `0` SIMD), `pass2-gully.wat` (`3,541 B`, `0` SIMD), and `pass2-filter-emit.wat` (`4,014 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B` each, `0` Relaxed SIMD, `0` imports, `0 memory.grow`) — completing `6/6 = 100%` SIMD coverage in `packages/worldgen/src/life/placement/wasm/pass2-batch/` — while preserving exact `0-ULP` parity and measuring before/after per-tile plant placement timings.

## Baseline (`origin/main`)
- `pass2-prep-prov.wasm`: `3,491 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `pass2-gully.wasm`: `3,541 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `pass2-filter-emit.wasm`: `4,014 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- Measuring baseline `pass2-batch/wasm.test.ts` and isolated `pass2-prep-prov` / `pass2-gully` / `pass2-filter-emit` timings next.
