# 2026-12-09 — `worldgen-weather` (`#1269`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Spec:** [`docs/tasks/worldgen-weather.md`](../tasks/worldgen-weather.md)
- **Design:** [`docs/design/23-weather-atmosphere-water.md`](../design/23-weather-atmosphere-water.md), [`docs/decisions/2026-12-08-weather-function-of-time.md`](../decisions/2026-12-08-weather-function-of-time.md)
- **Issue:** `#1269`
- **PR:** `#1271`

## What Was Built

Implemented the pure, deterministic, time-varying Ringworld weather field in `@arcward/worldgen` (`packages/worldgen/src/weather/`):
- `types.ts`: `WEATHER_FLAG = 'weather'`, `PrecipKind` (`'none' | 'rain' | 'snow' | 'dust'`), `WeatherLightHint`, `WeatherSample`, and reusable `createWeatherSample()`.
- `field.ts`:
  - `weatherInto(ctx, pos, timeS, out, light?)` and `weatherAt(...)`: pure function of `(RingContext, RingPos, timeS, light?)` with per-`RingContext` `WeakMap` state, strict `@arcward/detmath` math (`clamp`, `dexp`, `dsin`, `dsqrt`, `smoothstep`, zero banned `Math.*`), bit-exact `s mod circumferenceM` coordinate wrapping across `s = 0`, seasonal cycle anchoring via `deriveSeasonCycle(ctx.spec)` and `climateInto(...)`, terminator cloud/wind fronts driven by `|light.litGradS|`, rim-wall orographic cloud pileup and inward katabatic downslope flow within `8 * H`, ring-periodic advected synoptic & gust `fbm2` fields moving along `climate.windSign`, `3x3` periodic convective/rim storm cells, rain/snow (`tempC <= 0.5 °C`)/desert-dust transitions, Beer-Lambert visibility `[400, 120_000] m`, and `> 5 * H` (`airDensity < 0.007`) high-altitude suppression (`visibilityM = Infinity`, `precipRate = 0`, `cloudCover = 0`, `stormCellDistM = Infinity`).
  - `sampleWeatherBand(ctx, width, height, timeS, outCloud, outPrecip)`: evaluates ring-wide `[0..255]` normalized cloud and precipitation bands reusing caller buffers and `@arcward/noise` `fbm2Tile` plus row-hoisted `ringClimate(ctx)` bilinear moisture lookup.
- `index.ts` and `packages/worldgen/src/index.ts` (strictly additive block after `./water/network/pack.ts` before `./worker.ts`).
- `packages/worldgen/golden/1-dev/weather.json`: calibrated bit-exact golden fingerprints across all 5 ring presets (`bishop`, `great`, `orbital`, `small`, `tuned`).
- Note per `docs/tasks/README.md`: Pure Layer 4 library with no visible UI/render change yet (`render-weather` and `audio-weather` consume these fields downstream). Zero edits to `packages/core`, `packages/worldgen/AGENTS.md`, or `pnpm-lock.yaml`.

## Verification & Budgets

All commands below ran after the final code edit:

- `pnpm biome check packages/worldgen/src/weather packages/worldgen/src/index.ts packages/worldgen/golden/1-dev/weather.json`: `9` files checked, `0` errors, `0` warnings.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`.
- `pnpm turbo run typecheck lint --affected`: `6/6` tasks PASS (`1.143s`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `34 passed | 1 skipped (35)` files, `219 passed | 1 skipped (220)` tests (`weather/weather.test.ts` `8/8`, `weather/golden.test.ts` `1/1`).
- `@arcward/perfkit` `measureBudget` (`runnerFactor = 1.00`, `great` ring):
  - `weatherInto`: **`1813 ns/sample`** (`1.81 us/sample` vs `< 2.0 us/sample` real budget, `< 20 us` CI 10x cap).
  - `sampleWeatherBand(1024x32)`: **`2.00 ms`** (vs `< 6.0 ms` real budget, `< 60 ms` CI 10x cap).
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/weather/golden.browser.test.ts`: `1/1` PASS (`1.10 s`, bit-for-bit parity with `golden/1-dev/weather.json`).
- `pnpm --filter @arcward/web build`: PASS (`481 ms`).
