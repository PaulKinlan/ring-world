# 2026-12-11 — Fix #5231: Calm default ambient audio gains so stacked engines stay subtle

**Tool / Model:** Antigravity (`ui-craft`)  
**Issue:** [#5231](https://github.com/PaulKinlan/ring-world/issues/5231)  
**Branch:** `antigravity/fix-5231-subtle-ambient-audio`

## Root cause

Three default-on audio stacks (`audio-ambience`, `audio-soundscape`, and `audio-director`'s 22 engines) ran simultaneously near unity (`0.52–0.78` per engine) behind `DEFAULT_CATEGORY_GAINS.* = 1.0`, `DEFAULT_MASTER_VOLUME = 0.85`, and a `-3 dB` limiter threshold, stacking wind/water/biome/music beds into an overwhelming constant wall of sound.

## What we did

- **`apps/web/src/audio/ambience-boot.ts`:** Lowered `AMBIENCE_BASE_VOLUME` (`0.60 -> 0.16`) and added `AMBIENCE_WITH_SOUNDSCAPE_VOLUME = 0.08` so `audio-ambience` ducks cleanly when `audio-soundscape` is active (via `app.flags`, `data-arcward-audio-soundscape`, or live `AUDIO_SOUNDSCAPE_STATE_EVENT`, cleaned up on dispose).
- **`apps/web/src/audio/soundscape-boot.ts`:** Lowered `SOUNDSCAPE_BASE_VOLUME` (`0.60 -> 0.18`) and `FOOTSTEP_BASE_VOLUME` (`0.55 -> 0.30`).
- **`apps/web/src/audio-director/types.ts`:** Dialed all 17 ambient bed `AUDIO_DIRECTOR_*_BASE_GAIN` defaults down from `0.55–0.72` into `0.14–0.18` (`MUSIC: 0.14`, `HABITAT: 0.15`, `BIOME: 0.16`, `WATER: 0.18`, `CYLINDER`/`VOLCANIC`/`DESERT`/`SOARING_WIND`/`TIDAL_ESTUARY`/`REDWOOD_CANOPY`/`CORAL_LAGOON`: `0.16`, `GLACIER`/`BUILDERS_GATE`/`CAVE_DRIP`: `0.17`, `SHELTER`: `0.18`, `AURORA_CHOIR`: `0.14`, `OBSIDIAN_STEPPE`: `0.15`), and dialed interactive/cue bases (`BEACON: 0.22`, `TRAVERSAL: 0.25`, `MAGLEV: 0.25`, `EXCAVATION: 0.25`, `STORM: 0.28`).
- **`packages/audio/src/bus/types.ts`:** Lowered `DEFAULT_CATEGORY_GAINS` (`ambience: 0.38`, `soundscape: 0.38`, `weather: 0.45`, `fauna: 0.45`, `stings: 0.55`, `footsteps: 0.7`, `craft: 0.7`, `echoStones: 0.75`, `ui: 0.75`), `DEFAULT_MASTER_VOLUME = 0.65`, and `DEFAULT_AUDIO_LIMITER_CONFIG.thresholdDb = -6`.
- **Tests:** Updated `apps/web/src/flags/audio-ambience.test.ts` and `apps/web/src/flags/audio-soundscape.test.ts` to reference the exported base constants and added subtle-gain ceiling + soundscape-ducking regression tests across `packages/audio/src/bus/bus.test.ts`, `apps/web/src/flags/audio-ambience.test.ts`, and `apps/web/src/audio-director/audio-director.test.ts`.

## Checks

- Pending targeted audio suites, `pnpm check --strict --browser=none`, and fast-track `[chromium-slot]` `pnpm check --strict`.
