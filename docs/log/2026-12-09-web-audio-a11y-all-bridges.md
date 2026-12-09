# 2026-12-09 — Extend live `?flags=a11y-settings` audio controls and WCAG captions HUD forwarding to weather, craft, fauna, and echo-stones (`Closes #1824`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1824` (`docs/design/25-audio.md`, `docs/design/30-accessibility.md`, complementing `#1552`)

## What changed
- **`apps/web/src/craft/audio.ts`** & **`audio.test.ts`**:
  - Subscribed to `subscribeAudioA11yPreferences` (`apps/web/src/audio/a11y-bridge.ts`), applying persisted and live `effectsGain` (`0.75 * effectsGain`) and `monoAudio` to `CraftAudioController` and detaching cleanly on `stop()`.
- **`apps/web/src/weather/boot.ts`** & **`boot.test.ts`**:
  - Subscribed to `subscribeAudioA11yPreferences`, passing persisted + live `rainGain: ambienceGain`, `thunderGain: effectsGain`, and `mono: monoAudio` into `startWeatherAudio` (`WeatherAudioHandle`), detaching on `stop()`.
  - Forwarded directional `onThunderArrive` events onto `AUDIO_CAPTIONS_CUE_EVENT` (`arcward:audio-soundscape-cue`, `kind: 'weather-thunder'`) so `[data-panel="audio-captions"]` displays incoming thunder with direction indicator.
- **`apps/web/src/fauna/boot.ts`** & **`boot.test.ts`**:
  - Subscribed to `subscribeAudioA11yPreferences`, syncing `faunaGain: ambienceGain` and `mono: monoAudio` both into steady-state `audioInput` and live `audio.update(...)`, detaching on `stop()`.
  - Forwarded directional `FaunaCueEvent` cues onto `AUDIO_CAPTIONS_CUE_EVENT` (`arcward:audio-soundscape-cue`, `kind: 'fauna-' + cue.kind`) alongside `AUDIO_FAUNA_CUE_EVENT`.
- **`apps/web/src/echo-stones/boot.ts`** & **`apps/web/src/flags/echo-stones.test.ts`**:
  - Subscribed to `subscribeAudioA11yPreferences`, applying persisted + live `effectsGain` (`0.85 * effectsGain`) and dynamic `mono` (`Boolean(opts.mono) || prefs.monoAudio`) into `EchoStonePlayer` and spatial pan/caption routing, detaching on `stop()`.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `biome check apps/web`: PASS (`329` files, `0` issues)
- `@arcward/web` `typecheck` (`tsconfig.json` + `tsconfig.node.json`): PASS
- `@arcward/web` Node Vitest (`craft/audio`, `weather/boot`, `fauna/boot`, `flags/echo-stones`): **4/4 files, 13/13 tests PASS** (`3.35 s`; weather HUD `3.5 us/poll`, fauna `stepNow 0.3319 ms` vs `0.50 ms` budget)
- `@arcward/web` Chromium isolated (`src/flags/echo-stones.browser.test.ts`): **1/1 file, 1/1 test PASS** (`1.52 s`)
