# Overview Overlays Fixed-Width SIMD & Linear RAM Reduction (#6707, Refs #5376)

[antigravity wave41-builder] Optimization of `packages/worldgen/src/overview/plants/**` and `packages/worldgen/src/overview/preview/wasm/**` + `inland-water.ts` following Design 70 (`ALGO_TS_FIRST`, fixed-width SIMD `<= 4,096 B`, `0` Relaxed SIMD, `0` imports, tight bounded linear memory, `0-ULP` / bit-exact parity).

## Baseline (`origin/main@ab23636ea`)

- Pending baseline timings and audit.

## Changes

- Pending implementation.

## Verification

- Stage 1 (off-GPU Node checks): pending.
- Stage 2 (browser/WebGPU checks + `Workers Builds: arcward`): pending.
