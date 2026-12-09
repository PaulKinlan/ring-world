# Session Log — 2026-12-09 — Web `?flags=weather-precip` Synoptic Barometer & Forecast HUD Bridge (`#1827`)

**Tool / Model:** `antigravity` (`gemini-flash-next`)
**Branch:** `antigravity/feat-web-weather-hud-bridge`
**Issues:** Closes #1827, Refs #1298, #1660

## Summary

- Added [`apps/web/src/weather/hud.ts`](../../apps/web/src/weather/hud.ts) (`attachSynopticWeatherHud`, `buildSynopticWeatherDetail`):
  - Zero-allocation scratch sampling (`nowScratch`, `aheadScratch`) over `@arcward/worldgen` `weatherInto` via `sharedMainRingContext(spec)`, computing barometric `pressureHpa`, 5-minute lookahead `pressureTrend`, `frontPhase`, `windDirDeg`, and clamped metrics sanitized cleanly through `@arcward/ui`'s `normalizeWeatherHudDetail`, with vacuum ring fallback (`airDensity <= 0.005` -> `frontPhase: 'vacuum'`, `BAROMETER_MIN_HPA`).
  - Streams updates on `WEATHER_PRECIP_HUD_EVENT`, replays cleanly on `WEATHER_PRECIP_HUD_READY_EVENT`, handles `WEATHER_PRECIP_HUD_ACTION_EVENT` (`scan-front` immediate sample, `toggle-mute` advisory mute sync), respects Clean View (`.aw-clean` via DOM check + `MutationObserver`) and `prefers-reduced-motion` (`matchMedia`), resets cleanly across `app.onRingChange`, and tears down all timers/listeners while emitting `active: false, visible: false` in `stop()`.
- Updated [`apps/web/src/flags/weather-precip.ts`](../../apps/web/src/flags/weather-precip.ts) to lazily import `../weather/hud.ts` inside `apply(app)` with immediate-stop teardown safety (`0` top-level imports, `0` overhead on bare `/`, preserving `task: 'render-weather'`).
- Added [`apps/web/src/weather/hud.test.ts`](../../apps/web/src/weather/hud.test.ts) and expanded [`apps/web/src/flags/weather-precip.test.ts`](../../apps/web/src/flags/weather-precip.test.ts).

## Verification (off-GPU / Node + Vite build)

- `pnpm biome check --write apps/web/src/weather apps/web/src/flags/weather-precip.ts apps/web/src/flags/weather-precip.test.ts`: `Checked 6 files in 27ms`, `0` errors.
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run --project node src/weather src/flags/weather-precip.test.ts`: `3 passed (3)`, `8 passed (8)` (`1.00s`; `boot.test.ts` `3/3`, `hud.test.ts` `3/3`, `weather-precip.test.ts` `2/2`; `sampleNow=0.00623 ms/poll` vs `0.50 ms` real budget).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web build`: PASS (`743 modules transformed`, `✓ built in 630ms`, lazy chunk `dist/assets/hud-*.js 5.08 kB`).
