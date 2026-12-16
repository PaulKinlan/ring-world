# 2026-12-16 — Worldgen 100% Idle WASM Linear-Memory Disposal (#6826, Refs #5376, #5374)

- **Branch:** `antigravity/worldgen-100pct-wasm-idle-6826`
- **Issue:** Closes `#6826` (`Refs #5376`, `#5374`)

## Summary

Wired `createWasmIdleController` (`1,000 ms` idle timeout with `.unref?.()`, retaining the compiled `WebAssembly.Module` while dropping the `WebAssembly.Instance` and linear-memory typed-array views) across the final 12 un-disposed `@arcward/worldgen` WASM kernels (11 runtime TypeScript files across 7 directories), bringing `@arcward/worldgen` idle WASM disposal coverage to **74 / 74 (100%)**.

## Files Changed

- `packages/worldgen/src/caves/wasm/runtime.ts`: added `disposeCavesWasmInstance()`, `hasCavesWasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()` while preserving `cachedModule`.
- `packages/worldgen/src/climate/wasm/index.ts`: added `disposeClimateWasmInstance()`, `hasClimateWasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()`, and updated `sampleClimateWasmTrusted` to call `getRuntime()` so hot-path climate sampling extends the idle window and cleanly re-instantiates after idle disposal.
- `packages/worldgen/src/ecology/wasm/runtime.ts`: added `disposeEcologyWasmInstance()`, `hasEcologyWasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()`.
- `packages/worldgen/src/journeys/wasm/runtime.ts`: added independent `probeIdle` and `pairIdle` controllers, `disposeJourneysWasmInstances()`, `hasJourneysWasmInstancesForTests()`, and `touch()` in `getProbeRuntime()` and `getPairRuntime()`.
- `packages/worldgen/src/terrain/wasm/runtime.ts`: added `disposeTerrainWasmInstance()`, `hasTerrainWasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()`.
- `packages/worldgen/src/terrain/wasm/scalar-runtime.ts`: added `disposeTerrainScalarWasmInstance()`, `hasTerrainScalarWasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()`.
- `packages/worldgen/src/terrain/wasm/v2-runtime.ts`: added `disposeTerrainV2WasmInstance()`, `hasTerrainV2WasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()`.
- `packages/worldgen/src/water/network/wasm/index.ts`: added `cachedModule` retention, `disposeWaterNetworkWasmInstance()`, `hasWaterNetworkWasmInstanceForTests()`, and `idleController.touch()` in `getState()` as well as `markLake` / `extractOutline`.
- `packages/worldgen/src/water/network/wasm/flood.ts`: added `cachedModule` retention, `disposeWaterFloodWasmInstance()`, `hasWaterFloodWasmInstanceForTests()`, re-exported grid disposal/test helpers, and updated `resetWaterFloodWasmForTest()`.
- `packages/worldgen/src/water/network/wasm/grid.ts`: added `cachedGridModule` retention, `disposeWaterGridWasmInstance()`, `hasWaterGridWasmInstanceForTests()`, `gridIdleController.touch()` in `getGridState()`, and updated `resetGridWasmForTest()`.
- `packages/worldgen/src/water/wasm/runtime.ts`: added `disposeWaterGroundWasmInstance()`, `hasWaterGroundWasmInstanceForTests()`, and `idleController.touch()` in `getRuntime()`.
- `packages/worldgen/src/wasm-idle.test.ts`: added fake-timer `1,000 ms` automatic idle disposal + zero `WebAssembly.Module` recompilation (`0` module compilations, `12` re-instantiations) + manual disposal tests, plus bit-exact `0-ULP` output parity verification across dispose + re-instantiation for all 12 kernels.

## Verification

- Stage-1 off-GPU checks (`pnpm --filter @arcward/worldgen exec vitest run --project node src/wasm-idle.test.ts`, Biome check, and full `env -u CI pnpm check --strict --browser=none`) recorded on the PR head commit before marking ready.
