# 2026-12-15 — Perf: `cylinder-overview-kernel.wat` fixed-width SIMD & linear RAM tightening (`#6711`, `Refs #5376`)

## Goal
Vectorize `packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wat` (`3,875 B`, `0` SIMD, `(memory 6 6)` / `384 KiB`) using fixed-width WASM SIMD (`f64x2` / `i32x4` / `f32x4`, `<= 4,096 B`, `0` Relaxed SIMD, `0` imports) and tighten linear memory pages while preserving `0-ULP` `f32` height and byte-exact `RGBA8` parity with pure TypeScript across `oneill-habitat-v1`, `oneill-banded-v1`, and `topopolis-v1`.

## Baseline (`origin/main`)
- `cylinder-overview-kernel.wasm`: `3,875 B` (`<= 4,096 B`), `0` SIMD ops, `0` imports, `(memory 6 6)` (`393,216 B` / `384 KiB`).
- `wasm.test.ts` (4096×64):
  - `oneill-habitat-v1`: `ts~=334.05 ms -> wasm=5.83 ms` (`57.3x`)
  - `oneill-banded-v1`: `ts~=190.02 ms -> wasm=3.46 ms` (`54.9x`)
  - `topopolis-v1`: `ts~=350.40 ms -> wasm=8.73 ms` (`40.1x`)

## Changes
- Pending implementation in `packages/worldgen/src/generators/overview-wasm/**`.
