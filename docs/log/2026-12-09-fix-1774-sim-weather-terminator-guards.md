# 2026-12-09 — Harden `packages/sim/src/weather-terminator/` (`#1774`)

- **Author:** `[antigravity gemini-4-neon]` (contracts)
- **Issue:** `#1774`

## Changes
- `packages/sim/src/weather-terminator/field.ts`:
  - Guarded `smoothWave()` against non-finite `cycles` so overflowing `u`/`timeS` expressions never poison `gustPulse` or gust outputs with `NaN`.
  - Sanitized custom `opts.tuning` fields (`minCeilingM`/`maxCeilingM` ordering, `ceilingScaleH`, mist/dew heights & weights, gust magnitudes, `rimSlopeStartNorm`, `audioGustReferenceMps`) and replaced `Math.sqrt(gs*gs + gu*gu)` with `Math.hypot(out.gustS, out.gustU)` with finite guards.
- `packages/sim/src/weather-terminator/state.ts`:
  - Cleared `TerminatorWeatherRuntime` (`clearRuntimeState`) in `stepTerminatorWeather()` when `?flags=terminator-weather` is disabled (O(1) zero-alloc on dormant worlds via `runtimes.get(world)`).
  - Guarded `pos.ts0 * TILE_BASE_M + pos.s` float64 overflow ahead of `floorMod` (preventing `NaN` `sNorm` reaching `climateInto`), negated the climate-refresh comparison to `!(distSq <= distM * distM)` so overflowing `ds`/`du` triggers refresh, and guarded finite `aglM`.
- `packages/sim/src/weather-terminator/weather-terminator.test.ts`:
  - Added regression coverage for non-finite/inverted tuning & extreme `u`, flag-disable teardown & re-enable refresh, and `ts0`/`u` overflow handling (`#1774`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/sim` `tsc --noEmit`: PASS
- `@arcward/sim` `biome check src/weather-terminator/`: PASS (`5` files, `0` issues)
- Node `packages/sim/src/weather-terminator/weather-terminator.test.ts`: **1/1 file, 6/6 tests PASS** (`eval=3.69 us/call` vs `20 us`, `idle=0.041 us/tick` vs `5 us`, `active=3.38 us/tick` vs `20 us`)
