# 2026-12-08 — M2 Procedural Weather Acoustics: Rain-Droplet Grains & Speed-of-Sound Delayed Thunder (`#1189`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-1189-audio-weather`
**Issue:** `Closes #1189`

## What was done

Implemented zero-allocation procedural rainfall and speed-of-sound delayed rolling thunder synthesis in `@arcward/audio` (`packages/audio/src/weather/**` + additive re-exports in `packages/audio/src/index.ts`), fulfilling `docs/design/25-audio.md` #1 (*"Far events arrive late: thunder from a storm 10 km away comes 30 seconds after the flash. Air absorption: high frequencies fade with distance, so far thunder rumbles"*) and `docs/design/30-accessibility.md`:

- `packages/audio/src/weather/types.ts`: `SPEED_OF_SOUND_MPS = 343`, `MAX_THUNDER_DISTANCE_M = 25_000`, `WeatherParams` sanitization, `computeThunderPropagation(distanceM, airDensity, heightM, airThicknessM)` (acoustic arrival delay `d / 343`, exponential distance air-absorption lowpass `95–2800 Hz`, near-range crack mix, distance-elongated rolling duration, vacuum exact `0`), and `formatThunderCaption()` directional WCAG 2.2 AA caption formatter (`'Thunderclap'` vs `'Distant thunder rolling'`).
- `packages/audio/src/weather/voice.ts`: `WeatherVoice` stereo rain sheet + pre-allocated 6-slot stochastic rain-droplet grain pool (muffled smoothly under `shelter` / `submerged`) + 8-slot speed-of-sound pending thunder delay queue + 2-slot rolling thunderclap synthesizer (crack burst + multi-reflection dual-SVF rumble + distance air-absorption LP). Soft-limited to `[-0.9, 0.9]`, bit-identical `mono` collapse, exact `0` idle/vacuum fast-path, strict denormal/NaN guards.
- `packages/audio/src/weather/{protocol,worklet,start}.ts`: `'arcward-weather'` `AudioWorkletProcessor` + `startWeatherAudio(ctx, opts?)` with `scheduleThunder()`, `setParams()`, `setVolume()`, `onThunderArrive` callback (for live directional captions), `stats()`, and idempotent `safeTeardownWorklet` teardown.
- `packages/audio/src/weather/{weather.test.ts,start.browser.test.ts}`: Unit, speed-of-sound arrival timing (`0.5 s` at `171.5 m`, `~29.15 s` at `10 km`), near-vs-far air-absorption spectral rolloff, shelter muffling, mono/vacuum invariants, `@arcward/perfkit` `measureBudget` CPU check, and Chromium `OfflineAudioContext` + live `AudioContext` AudioWorklet tests.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/audio typecheck`: PASS
- `pnpm --filter @arcward/audio lint`: PASS (`69 files`, 0 issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/weather/weather.test.ts`: **5/5 PASS**
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/weather/start.browser.test.ts`: **2/2 PASS**
- **CPU budget (`@arcward/perfkit` `measureBudget`, active rain + droplets + rolling thunder, 128 frames @ 48 kHz, budget `< 0.15 ms`):**
  - `0.0217 ms` raw / `0.0217 ms` normalised (`factor=1.00`, `~6.9x` under budget)
