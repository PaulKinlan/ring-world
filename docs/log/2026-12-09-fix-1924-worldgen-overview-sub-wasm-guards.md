# 2026-12-09 — `worldgen/overview` inland-water & plants WASM alignment, byte-cap, buffer/range & trap guards (#1924)

**Agent:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-1924-worldgen-overview-sub-wasm-guards`  
**Issue:** #1924

## Root cause

1. **`packages/worldgen/src/overview/preview/wasm/index.ts`:**
   - `align8(n)` used `(n + 7) & ~7`, wrapping `>= 2 GiB` offsets negative (proven in TDD: `100_000 x 100_000` wrapped to negative, bypassed `ensureBytes()`, and threw `RangeError: offset is out of bounds` inside `syncResidentOverview()`).
   - `ensureBytes()` had no byte cap and did not catch `mem.grow()` OOM throws.
   - `syncResidentOverview()`, `accumulatePackedNetworkWasm()`, and `applyInlandWaterBandWasm()` did not validate safe-integer dimensions, packed buffer layout offsets against `buf.byteLength`, row ranges (`0 <= r0 <= yStart <= yEnd <= height`), TypedArray buffer lengths, finite physical parameters, or catch WASM traps.
2. **`packages/worldgen/src/overview/plants/wasm/runtime.ts`:**
   - `align8(n)` used `(n + 7) & ~7` (int32 wraparound).
   - `applyOverviewPlantsWasm()` did not validate safe-integer `cols`/`rows`/`speciesCount`/`width`/`height`/`r0`/`yStart`/`yEnd`/`activeCount`, TypedArray lengths, finite `waterLevelM`/`maxBlend`/`halfSat > 0`, or a `256 MiB` cap before `mem.grow()`, and did not catch WASM traps.

## Fix

- Replaced `align8` with `Math.ceil(n / 8) * 8` and enforced `MAX_WASM_BYTES = 256 * 1024 * 1024` in both runtimes.
- Hardened `ensureBytes()`, `syncResidentOverview()` (using `.subarray(0, nTexels)` and resetting `residentWater = null` ahead of sync/traps), `accumulatePackedNetworkWasm()`, and `applyInlandWaterBandWasm()` in `overview/preview/wasm/index.ts`.
- Hardened `applyOverviewPlantsWasm()` (including clean `0` early return on empty `yStart === yEnd` bands and `try/catch` returning `-1` on traps) in `overview/plants/wasm/runtime.ts`.
- Added TDD regression tests in `overview/preview/wasm/wasm.test.ts` and `overview/plants/wasm.test.ts` (both failed before patch, passed after).

## Verification

- `vitest run src/overview/preview/wasm/wasm.test.ts src/overview/plants/wasm.test.ts`: **2/2 files, 8/8 tests PASS** (`2.18 s`; bit-exact TS parity; `addPacked(64) = 4.95x`, `applyInlandWater(16384x32) = 1.36x`, `overview-plants(16384x32) = 1.69x`).
- `node tools/check/src/cli.ts`, `@arcward/worldgen` `tsc --noEmit`, and `biome check` (`4` files, `0` issues).
