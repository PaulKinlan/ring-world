# 2026-12-16 — Fixed-width SIMD & idle disposal for `features-probe`, `hull`, and `weather/point` WAT kernels (`#6803`)

- **Issue:** `#6803` (Refs `#5376`)
- **Branch:** `antigravity/worldgen-probe-hull-weather-simd-1`
- **Base commit:** `735e46a97` (`origin/main`)

## In progress
- Vectorizing `features-probe-kernel.wat` (`4,040 B`), `hull-kernel.wat` (`4,053 B`), and `point-kernel.wat` (`3,914 B`) with fixed-width WASM SIMD (`0` Relaxed SIMD, `<= 4,096 B` each, no new imports, static memory / `0 memory.grow`) and wiring `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`) idle disposal in `hull/wasm/runtime.ts` (and verifying existing idle disposal in `features` and `weather`).
