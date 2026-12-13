# 2026-12-13 — `perf-w45-worldgen-caves-ecology-simd` (#5886)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-5886-worldgen-caves-ecology-simd`
- **Issue:** `#5886` (Wave 45-D)

## Plan & Baseline

1. Audit hot inner loops across `packages/worldgen/src/caves/wasm/caves-kernel.wat`, `packages/worldgen/src/ecology/wasm/ecology-step-kernel.wat`, and `packages/worldgen/src/ecology/init-wasm/ecology-init-kernel.wat`.
2. Upgrade hot scalar loops to bounded `v128` SIMD (`<= 4,096 B` wire cap, explicit `(memory min max)` passing `tools/check/src/wasm-bounds.ts`, zero external imports) while preserving 0-ULP / bit-exact parity.
3. Verify parity + paired interleaved `ABBA` `measureBudget` speedups (`>= 2x`) across all tests and goldens.
