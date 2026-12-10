# 2026-12-09 — Wire Live `alpine-glacier` (#3077) & `desert-canyon` (#3169) AudioWorklets into `?flags=audio-director`

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-director-glacier-desert`

## What changed
Strictly inside `apps/web/src/audio-director/{types,boot,audio-director.test}.ts` (zero edits to `apps/web/src/flags/audio-director.ts`, `packages/audio/`, `packages/core`, `audio-compass/`, `sound-mixer/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD elements):

1. **Pure Sample Builders & Status (`apps/web/src/audio-director/types.ts`):**
   - Added `AUDIO_DIRECTOR_GLACIER_BASE_GAIN = 0.72` and `AUDIO_DIRECTOR_DESERT_BASE_GAIN = 0.7`.
   - Added `AudioDirectorGlacierStatus`, `BuildAlpineGlacierInput`, `buildAlpineGlacierSample`, `resolveAudioDirectorGlacierStatus`, `AudioDirectorDesertStatus`, `BuildDesertCanyonInput`, `buildDesertCanyonSample`, `resolveAudioDirectorDesertStatus`, plus additive `glacier` and `desert` status/handle fields on `AudioDirectorStatus` and `AudioDirectorController`.
   - Routes `glacial-lagoons-v1` onto rich calving fjord acoustics (`glacial-rich`), keeps `badlands-hoodoos-v1` strictly silent in `alpine-glacier` (`inactive`) while activating `canyon-rich` in `desert-canyon`, covers `desert-dunes-v1` (`dune-rich`), `canyon-rift-v1`/`mesa-buttes-v1`/`badlands-hoodoos-v1` (`canyon-rich`), and `salt-flats-v1` (`salar-rich`), with `bigint`-safe uint32 seeds and strict silence on airless vacuum, wrecked hulks, submerged dives, high altitude, and O'Neill Option B even (`6`) & odd (`3`) glass strips.
2. **Runtime AudioWorklet Wiring (`apps/web/src/audio-director/boot.ts`):**
   - Added optional `startGlacier` & `startDesert` injection hooks on `AttachAudioDirectorOptions`.
   - Lazily starts `startAlpineGlacier` and `startDesertCanyon` into `director.categoryInput('ambience')` on `unlock()` with graceful fallback when `AudioWorklet` is unavailable or `ready` rejects.
   - Synchronizes live weather (`arcward:weather` / `arcward:weather-coupled`), `a11y-settings` (`monoAudio`, `ambienceGain`, `reducedMotion`), `prefers-reduced-motion` media changes, master mute, `sim` `view` updates (AGL, Option B strip flips, submerged dives, height deltas), `pollWorldState()`, `onRingChange` resets, and idempotent `stop()` teardown (never closes caller `AudioContext`).
3. **Tests (`apps/web/src/audio-director/audio-director.test.ts`):**
   - Added comprehensive pure & runtime integration coverage for both worklets across proglacial lagoons, singing dunes, painted badlands, salt flats, Option B even/odd glass strips, vacuum/wrecked silence, weather wind swells, ring swaps, a11y/mute, rejected `ready` fallback, and idempotent `stop()`.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **4/4 files, 25/25 PASS (`850 ms`)**
- `./node_modules/.bin/vite build apps/web`: **1,878 modules PASS**
