# 2026-12-09 — `worldgen-weather` (`#1269`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Spec:** [`docs/tasks/worldgen-weather.md`](../tasks/worldgen-weather.md)
- **Design:** [`docs/design/23-weather-atmosphere-water.md`](../design/23-weather-atmosphere-water.md), [`docs/decisions/2026-12-08-weather-function-of-time.md`](../decisions/2026-12-08-weather-function-of-time.md)
- **Issue:** `#1269`

## Goal

Implement the pure, deterministic, allocation-free time-varying ring weather field in `@arcward/worldgen`:
- `packages/worldgen/src/weather/{types,field,index}.ts`
- `packages/worldgen/src/weather/{weather,golden}.test.ts`, `golden-cases.ts`, `golden.browser.test.ts`
- `packages/worldgen/golden/1-dev/weather.json`
- Re-exports in `packages/worldgen/src/index.ts` right after `./water/network/pack.ts`

## Progress

- Claimed `#1269`, branched `antigravity/feat-worldgen-weather` from `origin/main` (`5a3212e9`).
- Next: write unit/invariant/golden/budget tests (`weather.test.ts`, `golden.test.ts`, `golden.browser.test.ts`) first, then implement `weather/{types,field,index}.ts` and calibrate golden baselines and budgets (`weatherInto < 2.0 us/sample`, `sampleWeatherBand(1024, 32) < 6 ms`).
