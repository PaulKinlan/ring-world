# 2026-12-16 — Fixed-width SIMD & idle disposal for worldgen tail WAT kernels (`#6798`)

- **Issue:** `#6798` (Refs `#5376`)
- **Branch:** `antigravity/worldgen-tail-wasm-simd-1`
- **Base commit:** `9f9fe3f9e` (`origin/main`)

## In progress
- Vectorizing `fauna-place-kernel.wat`, `sites-kernel.wat`, `glyphs-kernel.wat`, and `context-kernel.wat` with fixed-width WASM SIMD (`0` Relaxed SIMD, `0` imports, `<= 4,096 B`, static `1/1` memory) and wiring `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`) + `dispose*WasmInstance()` across all 4 runtimes.
