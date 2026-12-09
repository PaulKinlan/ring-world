# 2026-12-09 — `fix(worldgen/climate)`: WASM `activeGridRef` aliasing & trap/bounds guards, `ringSeaLevelTemp` NaN guard & `marchRow`/`marchAcross` bounds (#1842)

- **Tool / model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** #1842
- **Branch:** `antigravity/fix-1842-worldgen-climate-guards`

## What changed
1. **`packages/worldgen/src/climate/wasm/index.ts`**
   - Invalidates `rt.activeGridRef = null` at the start of `tryBuildClimateGridWasm()` and before reloading linear memory in `trySampleClimateWasm()` so mutating WASM memory for another ring can never alias back onto a previously cached `ClimateGridRef`.
   - Validates integer `ns in [1, MAX_GRID_S]`, `nu in [2, MAX_GRID_U]` (eliminating `nu = 1` div-by-zero and negative `j0` OOB), `builderPeriodS in [1, 0x1fff_ffff]`, `firstPeriodX in [1, 0x3fff_ffff]`, `heightM`/`rain` length `>= ns * nu`, and finite numeric arguments before invoking WASM exports; wraps WASM exports in `try/catch` to degrade cleanly to pure TS fallback.
2. **`packages/worldgen/src/climate/climate.ts`**
   - Guards `ringSeaLevelTemp()` against non-finite `spec.atmosphere.density` and `spec.light.artificial.condition` so `detmath`'s `clamp(NaN, ...)` cannot poison `seaLevelTempC` to `NaN`.
   - Validates finite `waterM`/`qCentre` and `out.length`/`qIn.length >= heights.length` in `marchRow()` and `marchAcross()`.
   - Clamps `j0 >= 0` in `readGrid()`.
3. **`packages/worldgen/src/climate/climate.test.ts`**
   - Added regression tests for WASM `activeGridRef` cross-ring aliasing, malformed WASM dimensions/buffers/periods/`NaN` inputs, `NaN` density/artificial-condition ring specs, and `marchRow`/`marchAcross` bounds & finiteness checks.

## Checks
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/worldgen exec biome check .`: PASS (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/climate/`: PASS (`3/3` files, `16/16` tests, `2.00 s`; `golden.test.ts` 0-ULP PASS; `great grid WASM=1.41 ms vs TS=10.50 ms`, `climateInto=88 ns/sample`)
