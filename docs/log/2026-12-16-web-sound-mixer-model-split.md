# 2026-12-16 — Modularize `apps/web/src/sound-mixer/model.ts` (#7098, Refs #5374)

- **Owner:** `[antigravity worker]`
- **Task:** #7098 (`Refs #5374`) — #1 largest runtime file remaining in the repository

## Changes

Split `apps/web/src/sound-mixer/model.ts` (`1,444` LOC) into acyclic, cohesive `<= 600` LOC submodules under `apps/web/src/sound-mixer/model/` while leaving `apps/web/src/sound-mixer/boot.ts` untouched:

- `apps/web/src/sound-mixer/model/types.ts` — mixer constants, preset/state/telemetry/habitat/snapshot/guard interfaces.
- `apps/web/src/sound-mixer/model/presets.ts` — `SOUND_MIXER_PRESETS`, preset detection/application, `normalizeSoundMixerState`, `loadSoundMixerState`, and `saveSoundMixerState`.
- `apps/web/src/sound-mixer/model/telemetry.ts` — `extractDirectorTelemetry` (using a shared biome presence chip helper across identical estuary/canopy/steppe/lagoon/salar entries).
- `apps/web/src/sound-mixer/model/environment.ts` — `wrapSoundMixerAbsS`, `resolveSoundMixerBandPairs`, `classifySoundMixerHabitatStatus`, and `classifyAcousticEnvironment`.
- `apps/web/src/sound-mixer/model/guards.ts` — `applyMixerToDirector`, `isSoundMixerModalOpen`, `isSoundMixerCleanViewActive`, `shouldToggleSoundMixer`, and `shouldCloseSoundMixerOnEscape`.
- `apps/web/src/sound-mixer/model.ts` — `<= 600` LOC generator soundscape catalog/resolver (`hasCuratedSoundscapeProfile`, `resolveSoundMixerGeneratorSoundscape`, `formatSoundMixerSnapshotText`) + 29-symbol runtime and 18-type barrel re-export.
- `apps/web/src/sound-mixer/model-barrel.test.ts` — structural parity, `<= 600` LOC bound, acyclic import DAG, and zero `performance.now()` regression test.
- `tools/check/src/ratchets/god-files-allowlist.json` — removed `"apps/web/src/sound-mixer/model.ts": 1444` (`-1,444` cap LOC).

## Checks

- Targeted `@arcward/web` Node tests (`src/sound-mixer/ src/audio-director/salar-saltflats.test.ts`): verified 100% pass.
- Full Stage-1 `pnpm check --strict --browser=none` (`0` Chromium): recorded on the PR.
