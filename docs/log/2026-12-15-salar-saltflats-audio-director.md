# Session Log: Wire `salar-saltflats` lazy audio-director engine (`#6452`, refs `#5375`)

- **Date:** 2026-12-15
- **Issue:** #6452 (found while diagnosing `#5375`)
- **PR:** #6456 (`Closes #6452`, `Refs #5375`)
- **Branch:** `antigravity/m4-audio-director-salar-saltflats`

## Goal

Wire `@arcward/audio`'s `startSalarSaltflats` engine lazily into `apps/web/src/audio-director/` (with `5,000 ms` grace-period idle-stop teardown and `Sound Mixer` status compatibility) so opening `salt-flats-v1` activates the `salar-saltflats` Sound Mixer channel (`Mirror Basin NN%`) and plays procedural salt-flat audio without increasing bare `/` cold-boot preloads.

## Changes

- Added narrow lazy-load shim [apps/web/src/audio-director/engines/salar-saltflats.ts](../../apps/web/src/audio-director/engines/salar-saltflats.ts) and registered `salarSaltflats` in [apps/web/src/audio-director/engines/loaders.ts](../../apps/web/src/audio-director/engines/loaders.ts) (22nd lazy engine loader).
- Added pure model [apps/web/src/audio-director/model/salar-saltflats.ts](../../apps/web/src/audio-director/model/salar-saltflats.ts) and local threshold mirror `SALAR_SALTFLATS_VACUUM_DENSITY` (`0.005`) in [apps/web/src/audio-director/model/thresholds.ts](../../apps/web/src/audio-director/model/thresholds.ts):
  - `resolveSalarSaltflatsMode` maps `salt-flats-v1` -> `'mirror-basin'` and returns `null` for non-salar generators so bare `/` keeps it unloaded.
  - `buildSalarSaltflatsSample` enforces exact `0.0000` silence on airless vacuum (`<= 0.005`), `'wrecked'` hulls, O'Neill Option B glass skylight bays (`isPoseInOptionBSkylightWindow`), deep underwater (`heightM < -2.5`), and attenuates with ground/AGL altitude and cave occlusion.
- Added idle-stop-guarded runtime controller [apps/web/src/audio-director/runtime/salar-saltflats.ts](../../apps/web/src/audio-director/runtime/salar-saltflats.ts) using `attachEngineIdleStop` (`5,000 ms` grace-period stop + arrival crust-crackle trigger with `18_000 ms` cooldown + `failedEngines` fallback).
- Wired `salarSaltflats` into `model/director.ts`, `types.ts`, `runtime/context.ts`, and `boot.ts` (unlock wave, `syncAllEngineGains`, weather/cave/pose/poll/ring-swap syncs, earned `'dawn' | 'arch-rise' | 'overlook'` bloom `triggerBrineChime`, and `ctrl.salarSaltflats` getter).
- Updated [apps/web/src/audio-director/lazy-engines.test.ts](../../apps/web/src/audio-director/lazy-engines.test.ts) (22 loaders, `SALAR_SALTFLATS_VACUUM_DENSITY` mirror parity, 17 dormant engines unloaded on bare `/`, `'salt-flats-v1'` wake check) and added [apps/web/src/audio-director/salar-saltflats.test.ts](../../apps/web/src/audio-director/salar-saltflats.test.ts) (pure status + `Sound Mixer` `extractDirectorTelemetry` parity, silence invariants, live `attachAudioDirector` wiring, `5,000 ms` grace idle-stop teardown & re-entry restart, fallback).

## Measurements & Checks

- `@arcward/web` production build + `dev/worklet-dist.test.ts`:
  - `build=3767ms total=4070ms worklets=35 jsAssets=825 preloads=8 bootClosure=72` (bare `/` preload & boot closure unchanged).
- Stage 1 `pnpm check --strict --browser=none` run after merging latest `origin/main`.
