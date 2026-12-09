# 2026-12-09 — `worldgen/transit` overflow, null/prototype, degenerate-ring & WASM bounds guards (#1843)

**Agent:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-1843-worldgen-transit-guards`  
**Issue:** #1843

## Root cause

1. **`packages/worldgen/src/transit/lattice.ts`:**
   - `ringPosAbsS()` dereferenced `pos` unguarded, returned `NaN` on degenerate `circumferenceM <= 0` or non-finite coords, and overflowed `pos.ts0 * TILE_BASE_M + pos.s -> Infinity -> NaN` at `ts0 = 1e308`.
   - `ringPosFromAbs()` emitted `NaN` on degenerate `circumferenceM <= 0` or `tilesAround0 <= 0`.
   - `getTransitLayout()` indexed `CONDITION_RATES[spec.condition]` without `Object.hasOwn`, crashing on unknown runtime conditions or resolving prototype keys (`'toString'`).
   - `parseStationId()` crashed on non-string/null `id`.
   - `stationsNear()` crashed on null `centre`, let `deltaPosS()` overflow to `NaN` at extreme `ts0 = 1e308`, and overflowed `ds * ds + du * du` at extreme `centre.u`/`radiusM = 1e308`.
2. **`packages/worldgen/src/transit/route.ts`:**
   - `findTransitRoute()` did not guard degenerate `circumferenceM <= 0`, and `compressedDurationS()` could emit `NaN` on non-finite `totalDistM`/`maxSpan`.
3. **`packages/worldgen/src/transit/wasm/runtime.ts`:**
   - `syncLayout()` did not validate integer `cols`/`rows`, `crossStride > 0` (which prevents a WASM integer remainder-by-zero trap in `solveTransitRoute()`), or finite positive `circumferenceM`/`cellSpanS`, and did not isolate `buildAnchors()` throws.
   - `solveTransitRouteWasm()` did not validate in-range integer `startIdx`/`goalIdx` (`0 <= idx < cols * rows`) or catch WASM traps to fall back cleanly to pure TS.

## Fix

- Hardened `ringPosAbsS()`, `ringPosFromAbs()`, `getTransitLayout()`, `parseStationId()`, and `stationsNear()` (with bit-exact fast paths and `safeHypot()` overflow scaling) in `packages/worldgen/src/transit/lattice.ts`.
- Hardened `findTransitRoute()` and `compressedDurationS()` in `packages/worldgen/src/transit/route.ts`.
- Hardened `syncLayout()` and `solveTransitRouteWasm()` in `packages/worldgen/src/transit/wasm/runtime.ts`.
- Added TDD regression tests in `packages/worldgen/src/transit/transit.test.ts` and `packages/worldgen/src/transit/wasm.test.ts` (confirmed failing before patch, passing after).

## Verification

- `vitest run src/transit/transit.test.ts src/transit/wasm.test.ts src/transit/golden.test.ts`: **3/3 files, 15/15 tests PASS** (`golden.test.ts` bit-exact; `stationsNear orbital = 0.0023 ms` vs `0.5 ms` budget; `findTransitRoute10 orbital`: WASM `1.685 ms` vs TS `5.522 ms`, `3.28x`).
- `node tools/check/src/cli.ts`, `@arcward/worldgen` `tsc --noEmit`, and `biome check` on all 5 modified files.
