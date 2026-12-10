# 2026-12-09 — Wire Live `storm-audio` into `?flags=audio-director`

**Author:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-storm`

## What changed

- `apps/web/src/audio-director/types.ts`:
  - Added `AUDIO_DIRECTOR_STORM_BASE_GAIN` (`0.78`), `AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS` (`12_000`), `AudioDirectorStormStatus`, `StormWeatherSnapshot`, and pure `extractStormWeatherSample(detail, specAirDensity)` normalizing `WeatherHudSnapshot` (`arcward:weather`), `WeatherCoupledDetail` (`arcward:weather-coupled`), and minimal `{ windSpeedMps, severity }` payloads with strict `RingSpec` airless vacuum silence (`airDensity <= 0.01 -> 0`) and explicit `precipKind: 'none'` calm silence.
  - Added `readonly storm: AudioDirectorStormStatus` on `AudioDirectorStatus` and `readonly storm: StormFrontAudioHandle | null` on `AudioDirectorController`.
- `apps/web/src/audio-director/boot.ts`:
  - Connected `@arcward/audio`'s `startStormFrontAudio(ctx, director.categoryInput('weather') ?? director.masterOutput ?? null, ...)` lazily on `unlock()` (with graceful fallback when `AudioWorklet` is unavailable or `ready` rejects, never closing shared `ctx`), routing cleanly through `sound-mixer`'s Weather fader bus.
  - Subscribed to `arcward:weather`, `arcward:weather-coupled`, and `arcward:weather-flash` on both `window` and `document` (with O(1) bubbling-event deduplication and full detachment on both targets in `stop()`).
  - Wired distance-delayed rolling thunder (`triggerThunder`) for both direct `arcward:weather-flash` lightning events (reconstructing exact stereo pan via `Math.asin(pan)`) and active coupled storm cells (`stormCellDistM < 8_000 m`, `intensity >= 0.35`, cooldown-guarded and softened under `reducedMotion`), cave shelter muffling (`arcward:underground-cave-acoustics`), `a11y-settings` (`monoAudio`, `effectsGain`, `reducedMotion`), master mute sync, and full state reset + vacuum check on `onRingChange`.
- `apps/web/src/audio-director/audio-director.test.ts`:
  - Added comprehensive end-to-end integration test covering `weather` bus routing, `window` `WeatherHudSnapshot`, `document` `WeatherCoupledDetail` + thunder cooldown, `arcward:weather-flash` pan->azimuth & bubbling dedupe, cave shelter muffling, `a11y-settings` + mute, airless ring swap reset & vacuum silence, full `win`+`doc` listener cleanup on idempotent `stop()`, and graceful `AudioWorklet` fallback.

## Verification

- `node tools/check/src/cli.ts`: **15/15 PASS** (incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `exports`).
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **4/4 files, 18/18 tests PASS** (`bundle-diet.test.ts` 3/3 PASS — zero cold-boot impact).
- `./node_modules/.bin/vite build apps/web`: **1,528 modules PASS (`950 ms`)**.
