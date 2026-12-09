# 2026-12-09 — Wire Live `biome-ambience` into `?flags=audio-director`

**Author:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-biome`

## What changed

- `apps/web/src/audio-director/types.ts`:
  - Added `AUDIO_DIRECTOR_BIOME_BASE_GAIN` (`0.7`), `AudioDirectorBiomeStatus`, `isPoseInOptionBWindow(spec, pos)`, `buildBiomeAmbienceSample(input)`, and `resolveAudioDirectorBiomeStatus(active, sample, precomputed)`.
  - Added `readonly biome: AudioDirectorBiomeStatus` on `AudioDirectorStatus` and `readonly biome: BiomeAmbienceHandle | null` on `AudioDirectorController`.
- `apps/web/src/audio-director/boot.ts`:
  - Connected `@arcward/audio`'s `startBiomeAmbience(ctx, director.categoryInput('soundscape') ?? director.masterOutput ?? null, ...)` lazily on `unlock()` (with graceful fallback when `AudioWorklet` is unavailable or `ready` rejects, never closing shared `ctx`), routing straight through `?flags=sound-mixer`'s **Habitat & Birds** bus.
  - Synchronized live altitude, terrain height, wind speed, daylight, coastal ocean fraction, O'Neill axial interior elevation (`ends === 'caps'` & `h > 0.35 R`), instant horizontal O'Neill Option B window-strip muting, instant submerged muting (`altitudeM < -0.25 m`), `wrecked` biological silence, `a11y-settings` (`monoAudio`, `ambienceGain`, `reducedMotion`), master mute, airless ring-swap `reset()`, and clean idempotent `stop()`.
- `apps/web/src/audio-director/audio-director.test.ts`:
  - Added end-to-end integration test covering `soundscape` bus routing, coastal surf / alpine wind / O'Neill axial hum targets, instant horizontal Option B window-strip muting, underwater submerged muting, airless ring swap reset & vacuum silence, `a11y-settings` + mute, idempotent `stop()`, and graceful `AudioWorklet` fallback.

## Verification

- `node tools/check/src/cli.ts`: **15/15 PASS**.
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**.
- `@arcward/web` Node Vitest (`audio-director`, `bundle-diet`, `flags`, `flag-hub/catalog`): **4/4 files, 20/20 tests PASS**.
- `./node_modules/.bin/vite build apps/web`: **1,567 modules PASS (`2.01 s`)**.
