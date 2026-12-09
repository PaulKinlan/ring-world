# 2026-12-09 — Fix `#1805` (`@arcward/worldgen` weather advection/pos overflow & WASM bounds/grow fallback guards)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1805`
- **Branch:** `antigravity/fix-1805-worldgen-weather-guards`

## What changed

1. **`packages/worldgen/src/weather/field.ts` (`wrapPosToSNorm`, `advectPhaseNorm`, `safePeriodPhase`, `sampleWeatherBandTs`):**
   - Guarded `wrapPosToSNorm()` against float64 overflow in `safeTs0 + safeS * INV_TILE_BASE` (keeping the exact fast path when finite and falling back to component-wise `floorMod` on overflow) and validated finite `sNorm` in `[0, 1)`.
   - Added `advectPhaseNorm()` and `safePeriodPhase()`, keeping exact bit-for-bit original arithmetic when finite (preserving all weather goldens) and falling back to period-wrapped arithmetic when `STORM/SYNOPTIC/GUST_ADVECT_MPS * timeS` overflows at extreme finite `timeS` (`1e308`), preventing `floorMod(Infinity, 1) = NaN` from poisoning `WeatherSample` and `sampleWeatherBand`.
   - Clamped `j0 = Math.max(0, Math.min(nu - 2, Math.floor(gy)))` in `sampleWeatherBandTs()`.
2. **`packages/worldgen/src/weather/wasm/runtime.ts` (`tryAcquireWeatherBandSynBuffer`, `tryEvalWeatherBandWasm`):**
   - Validated safe integer dimensions and 32-bit aligned linear-memory bounds (`<= 0x4000_0000`) ahead of bitwise `align8()`, wrapped `refreshViewsIfGrown()` in `try/catch` returning `null` so `mem.grow` failures degrade cleanly to `sampleWeatherBandTs`, and validated `rainGridRef`/`colWidth`/`colNs` and output buffer lengths in `tryEvalWeatherBandWasm()`.
3. **`packages/worldgen/src/weather/weather.test.ts`:**
   - Added regression test verifying finite `weatherInto()` and bit-identical WASM/TS `sampleWeatherBand()` at `timeS = 1e308` & `pos = { ts0: 1e308, s: 1e308, u: 1e308, h: 120 }`, plus `null` fallback for oversized/non-integer WASM buffer requests.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check .`: **PASS** (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/weather/`: **PASS** (`3/3` files, `13/13` tests including `golden.test.ts` and `wasm/wasm.test.ts`)
  - `weatherInto`: `1349 ns/sample` (budget `2000 ns`)
  - `sampleWeatherBand(1024x32)`: `0.42 ms` (`WASM = 0.3878 ms` vs `TS = 1.8668 ms`, `4.81x` faster; budget `6 ms`)
