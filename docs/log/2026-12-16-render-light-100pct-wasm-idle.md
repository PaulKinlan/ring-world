# 2026-12-16 — `perf(render,light)` 1000ms Idle WASM Disposal for Final 2 Stateless Kernels (`#6833`, `Refs #5376, #5374`)

- **Branch:** `antigravity/render-light-100pct-wasm-idle-6833`
- **Base:** `origin/main@f0163ddec`
- **Issue:** `#6833`
- **Role:** `[antigravity worker]`

## Summary

Added `1,000 ms` `.unref?.()` idle WASM linear-memory disposal (`0 Date.now()`) to the final 2 stateless runtime WASM kernels across `@arcward/render` and `@arcward/light`:

1. `packages/render/src/shadows/wasm/runtime.ts`:
   - Separated cached `WebAssembly.Module` compilation (`cachedModule`) from live `WebAssembly.Instance` + typed-array views (`cachedRuntime`).
   - Wired `createWasmIdleController(..., RENDER_WASM_TIER1_IDLE_MS)` (`1,000 ms`, `.unref?.()`) from `packages/render/src/wasm-idle.ts` into `getShadowCascadesWasmRuntime()`.
   - Added `disposeShadowCascadesWasmInstance()` and `isShadowCascadesWasmInstantiatedForTest()`, and updated `resetShadowCascadesWasmForTest()` to clear timers, instance, and cached module.
2. `packages/light/src/wasm/runtime.ts`:
   - Separated cached `WebAssembly.Module` compilation (`cachedModule`) from live `WebAssembly.Instance` + typed-array views (`cachedRuntime`).
   - Added `LIGHT_WASM_IDLE_MS = 1000` `.unref?.()` idle timer (`touchIdleTimer()` / `clearIdleTimer()`), `disposeLightWasmInstance()`, and `resetLightWasmForTest()`, and tightened `isLightWasmInstantiatedForTest()` to check `cachedRuntime !== undefined && cachedRuntime !== null`.
3. Regression tests (`packages/render/src/shadows/wasm/wasm.test.ts`, `packages/light/src/wasm/wasm.test.ts`):
   - Added fake-timer tests confirming `999 ms` keeps the instance live, `1000 ms` disposes the instance while retaining `WebAssembly.Module` (`0` recompiles on wake), manual disposal frees the instance cleanly, and re-instantiated evaluation matches pre-idle output with 0-ULP bit parity.

## Stage-1 Off-GPU Checks (`0` Chromium)

- `@arcward/light` unit tests: `12/12` files (`82/82` tests) passed (`wasm.test.ts` `8/8`).
- `@arcward/render` Node tests: `337/337` files (`2494/2494` tests) passed.
- Biome (`runtime.ts` and `wasm.test.ts` in both packages): passed (`0` fixes).
- Full `env -u CI pnpm check --strict --browser=none` + `node tools/check/src/cli.ts`: run on Stage-1 commit (`pending` before push).
