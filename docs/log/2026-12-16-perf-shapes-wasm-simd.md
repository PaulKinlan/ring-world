# 2026-12-16 — Perf: Fixed-Width SIMD for `shapes-kernel.wat` and `frond-kernel.wat` (`#6777`, `Refs #5376, #5374`)

## Goal
Vectorize cold-boot procedural tree & foliage mesh kernels `packages/worldgen/src/life/shapes/wasm/shapes-kernel.wat` (`4,002 B`, `4/4` pages = `256 KiB`) and `frond-kernel.wat` (`3,131 B`, `4/4` pages = `256 KiB`) with fixed-width WASM SIMD (`f64x2` / `f32x4` / `i32x4` / `v128.store`, `0` Relaxed SIMD opcodes, `<= 4,096 B` each, `0` imports, `0 memory.grow`), preserving exact `0-ULP` bit-exact parity and recording before/after timings.

## Baseline (`origin/main@73b9e89aa`)
- `shapes-kernel.wasm`: `4,002 B <= 4,096 B`, `0` SIMD ops, `0` imports, `4/4` pages.
- `frond-kernel.wasm`: `3,131 B <= 4,096 B`, `0` SIMD ops, `0` imports, `4/4` pages.
- Recording baseline isolated & full species-mesh baking timings next.
