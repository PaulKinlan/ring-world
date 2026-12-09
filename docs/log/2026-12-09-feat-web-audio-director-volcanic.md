# Wire Live `volcanic-geothermal` (`#3011`) into `?flags=audio-director`

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-web-audio-director-volcanic`
- **Scope:** Strictly inside `apps/web/src/audio-director/{types,boot,audio-director.test}.ts` + this log file (zero edits to `apps/web/src/flags/audio-director.ts`, `packages/audio/`, `sound-mixer/`, `audio-compass/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD elements).

## What changed

1. **Pure geothermal sample mapping & status (`apps/web/src/audio-director/types.ts`):**
   - Added `AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN = 0.68`, `AudioDirectorVolcanicStatus`, `BuildVolcanicGeothermalInput`, `buildVolcanicGeothermalSample(input)`, and `resolveAudioDirectorVolcanicStatus(active, sample, precomputed?)`.
   - Added additive `volcanic: AudioDirectorVolcanicStatus` to `AudioDirectorStatus` and `volcanic: VolcanicGeothermalHandle | null` to `AudioDirectorController`.
   - Maps generator ID cleanly: rich fumarole steam, spring bubbles & caldera sub-tremor on `volcanic-caldera-v1` (`caldera-rich`), selective fissure vents on `basalt-columns-v1` & `canyon-rift-v1`, and exact silent `0` on non-volcanic worlds (`ring-v1`, `glacial-icecap-v1`, `desert-dunes-v1`, etc.), high altitude (`> 320 m AGL`), submerged dives, O'Neill Option B glass window strips (even `6` & odd `3` bands), airless vacuum (`density <= 0.02`), and wrecked hulks (`condition === 'wrecked'`). Uses `bigint`-safe `ringSpecSeedUint32`.
2. **Runtime AudioWorklet lifecycle wiring (`apps/web/src/audio-director/boot.ts`):**
   - Added optional `startVolcanic` injection hook on `AttachAudioDirectorOptions` (defaulting to `@arcward/audio` `startVolcanicGeothermal`).
   - Lazily starts `volcanic-geothermal` onto the `ambience` category bus on `unlock()` (never closes caller `AudioContext`, graceful fallback on missing `AudioWorklet` or rejected `ready`).
   - Syncs live `a11y-settings` (`monoAudio`, `ambienceGain`, `reducedMotion`), `prefers-reduced-motion` media changes, master mute, `arcward:weather` / `arcward:weather-coupled` wind & storm intensity, `sim` `view` updates (AGL, Option B strip flips, submerged dives, height deltas), `pollWorldState()`, `onRingChange` reset (`lastVolcanicTargets = null; volcanicHandle.reset(); syncVolcanicParams()`), and idempotent `stop()`.
3. **Tests (`apps/web/src/audio-director/audio-director.test.ts`):**
   - Added comprehensive unit & integration coverage for `volcanic-caldera-v1`, `basalt-columns-v1`, `glacial-icecap-v1`, `ring-v1`, high-altitude silence, even/odd Option B glass strip suppression, airless/wrecked silence, live `arcward:weather` reactivity, `a11y-settings` & mute sync, `onRingChange` resets, idempotent `stop()`, and rejected `ready` fallback.

## Checks

- `./node_modules/.bin/biome check apps/web/src/audio-director/` — 3 files checked, 0 issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts` — 4 files, 24/24 PASS (`1.14 s`).
- `./node_modules/.bin/vite build apps/web` — 1,803 modules built cleanly (`1.31 s`).
- `node tools/check/src/cli.ts` — `16/16` repo invariants PASS.
