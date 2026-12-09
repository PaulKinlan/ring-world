# Session Log — 2026-12-09 — Wire `desert-canyon` AudioWorklet into `?flags=audio-director`

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/feat-web-audio-director-desert-canyon`
- **Scope:** `apps/web/src/audio-director/{types.ts,boot.ts,audio-director.test.ts}` + this log (`0` edits to `packages/core`, `packages/audio`, `pnpm-lock.yaml`, or unowned files; zero eager impact on bare `/`).

## Summary of Changes

1. **Types & Deterministic Sample Mapper ([`apps/web/src/audio-director/types.ts`](../../apps/web/src/audio-director/types.ts)):**
   - Added `AUDIO_DIRECTOR_DESERT_CANYON_BASE_GAIN = 0.68`, `AudioDirectorDesertCanyonStatus`, `desertCanyon` on `AudioDirectorStatus` and `AudioDirectorController`, `BuildDesertCanyonInput`, `buildDesertCanyonSample(...)`, and `resolveAudioDirectorDesertCanyonStatus(...)`.
   - Maps live `RingSpec` generator IDs (`desert-dunes-v1` `'dune-rich'`, `canyon-rift-v1` / `mesa-buttes-v1` / `badlands-hoodoos-v1` `'canyon-rich'`, `salt-flats-v1` `'salar-rich'`, and all non-arid generators cleanly `'inactive'`), altitude/ground height, wind speed, solar heating (`daylight * (1 - 0.85 * eclipse)`), enclosure, O'Neill Option B even/odd strip suppression, vacuum (`<= DESERT_CANYON_VACUUM_DENSITY`), `wrecked`, submerged silence, and a11y mix (`monoAudio`, `reducedMotion`, `ambienceGain`, master mute) into a `DesertCanyonSample`.
2. **Runtime Integration ([`apps/web/src/audio-director/boot.ts`](../../apps/web/src/audio-director/boot.ts)):**
   - Added optional `startDesertCanyon` factory on `AttachAudioDirectorOptions` (defaulting to `@arcward/audio` `startDesertCanyon`).
   - Lazily starts `desert-canyon` on user gesture `unlock()` routed into `director.categoryInput('ambience') ?? director.masterOutput ?? null` with graceful `.catch()` fallback when AudioWorklet fails to load.
   - Synchronizes live weather wind speed, cave enclosure events, daylight/eclipse light polling, pose altitude/Option B/submerged transitions, `a11y-settings` (`monoAudio`, `ambienceGain`, `reducedMotion`), master mute, ring-swap `reset()`, and idempotent `stop()` (never closing caller `AudioContext`).
3. **Tests ([`apps/web/src/audio-director/audio-director.test.ts`](../../apps/web/src/audio-director/audio-director.test.ts)):**
   - Added full pure-target and live `attachAudioDirector` integration tests covering all 5 arid generators, non-arid/vacuum/wrecked/submerged/high-altitude silence, Option B even (`6`) & odd (`3`) glass strip suppression, live weather/enclosure/solar-eclipse updates, a11y/mute, ring-swap resets, idempotent `stop()`, and graceful `ready` rejection fallback.

## Verification

- `pnpm exec biome check apps/web/src/audio-director/` -> `3/3` files clean
- `pnpm --filter @arcward/web exec tsc --noEmit` -> `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-director/audio-director.test.ts` -> `1/1` file, `13/13` tests PASS
- `node tools/check/src/cli.ts` -> `17/17` repo checks PASS
- `pnpm --filter @arcward/web build` -> `1,869` modules transformed (`1.29s`), zero errors
- `#8544` IP-clean diff check -> `0` hits
