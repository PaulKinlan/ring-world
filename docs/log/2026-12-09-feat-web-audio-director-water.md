# 2026-12-09 — Wire Live `water-acoustics` into `?flags=audio-director` (`apps/web/src/audio-director/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-water`
**Scope:** `apps/web/src/audio-director/{types,boot,audio-director.test}.ts`, `docs/log/2026-12-09-feat-web-audio-director-water.md`

## What Was Built

Wired `@arcward/audio`'s procedural `startWaterAcoustics` (`#2860`, `arcward-water-acoustics`, underwater hydrophone rumble, Minnaert bubble percolation, distant whale sub-calls, shoreline wave-lap & waterfall cascade synthesizer) directly into `apps/web/src/audio-director/` (`?flags=audio-director`), keeping `apps/web/src/flags/audio-director.ts` 100% cold-boot-diet safe:

- **`apps/web/src/audio-director/types.ts`**:
  - Added `AUDIO_DIRECTOR_WATER_BASE_GAIN` (`0.72`), `AudioDirectorWaterStatus`, `GeneratorWaterProfile`, `resolveGeneratorWaterProfile(generatorId)` (tailored to `braided-delta-v1`, `coral-atoll-v1`, `archipelago-v1`, `alpine-fjord-v1`, `karst-towers-v1`, `canyon-rift-v1`, `terraced-garden-v1`, `basalt-columns-v1`, `glacial-icecap-v1`, and arid `desert-dunes-v1`/`mesa-buttes-v1`), `buildWaterAcousticsSample(input)` (altitude attenuation, shoreline & gorge/waterfall proximity, wind/storm `waveEnergy`, `bigint`-safe `RingSpec.seed`, strict O'Neill Option B glass window-strip suppression for both even `6` and odd `3` band counts, strict airless `density <= 0.02` vacuum silence), `resolveAudioDirectorWaterStatus()`, plus additive `water` status & controller getter.
- **`apps/web/src/audio-director/boot.ts`**:
  - Connects `startWaterAcoustics(ctx, director.categoryInput('ambience') ?? director.masterOutput ?? null, ...)` lazily on `unlock()` (never closing shared `AudioContext`, graceful fallback on missing `AudioWorklet` or rejected `ready`).
  - Syncs live altitude (including vertical depth changes while submerged `|h - prevHeightM| >= 1 m`), submerged dive transitions, Option B horizontal window-strip flips, weather `waveEnergy`, `a11y-settings` (`monoAudio`, `ambienceGain`, `reducedMotion` incl. `onA11yReducedMotion` & `onReducedMotionMedia`), master mute, `onRingChange` reset (also resetting `lastAglM`/`lastGroundH`/`lastHeightM` so submerged/aloft state from the prior ring never bleeds into the new ring), and idempotent `stop()`.
- **`apps/web/src/audio-director/audio-director.test.ts`**:
  - Added comprehensive unit & integration coverage pinning generator profiles (`braided-delta-v1`, `coral-atoll-v1`, `desert-dunes-v1`), altitude attenuation, `ambience` bus routing, submerged hydrophone activation, odd-band O'Neill Option B window-strip suppression, `a11y-settings` / mute sync, airless ring reset, idempotent `stop()` without closing caller `ctx`, and graceful `ready` rejection fallback.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio-director/`: PASS (`3` files, `0` issues).
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: PASS (`0` errors).
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: PASS (`4/4` files, `22/22` tests).
- `./node_modules/.bin/vite build apps/web`: PASS (`1,709` modules transformed, `1.31s`).
- `node tools/check/src/cli.ts`: PASS (`16/16`).
