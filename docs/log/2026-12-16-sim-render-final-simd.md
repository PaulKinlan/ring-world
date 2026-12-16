# 2026-12-16 — `perf(sim,render)`: Vectorize final 3 runtime scalar kernels + idle disposal (`#6811`, Refs `#5376`)

## Goal
Complete fixed-width WASM SIMD (`v128`, `0` Relaxed SIMD) + bounded idle-instance disposal across the final 3 remaining runtime scalar WASM kernels in `@arcward/sim` and `@arcward/render`:
- `packages/sim/src/craft/wasm/live-kernel.wat` (`4,019 B` -> `<= 4,096 B`)
- `packages/render/src/craft/wasm/particles-kernel.wat` (`4,068 B` -> `<= 4,096 B`)
- `packages/render/src/terrain/synthetic-wasm/synthetic-kernel.wat` (`2,222 B` -> `<= 4,096 B`)

## Baseline Measurements (before edits on `origin/main@8e760a2ec`)
- `live-kernel.wasm`: `4,019 B` (`<= 4,096 B`); `[sim/craft-live-wasm]` flat+lake flycycle `WASM=0.365us vs TS=1.060us (2.91x raw)`, ship `WASM=0.777us vs TS=1.744us (2.24x raw)`, 16-substep `WASM=1.301us vs TS=2.309us (1.77x raw)`, wavy flycycle `WASM=0.586us vs TS=1.345us (2.29x raw)`.
- `particles-kernel.wasm`: `4,068 B` (`<= 4,096 B`); `[craft-particles-wasm #1792] per-frame=0.63 us normalised (factor=1.00, real budget=50 us)`.
- `synthetic-kernel.wasm`: `2,222 B` (`<= 4,096 B`); `[synthetic-wasm] level-0 67x67 tile norm=0.308 ms (raw=0.344 ms, factor=1.13, real budget 0.60 ms)`.
