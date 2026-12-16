# 2026-12-16 — Modularize `apps/web/src/audio-director/boot.ts` (`#6879`)

## Summary

Modularized `apps/web/src/audio-director/boot.ts` from `2,510` LOC down to `566` LOC (`-1,944` LOC) and removed `apps/web/src/audio-director/boot.ts` completely from `tools/check/src/ratchets/god-files-allowlist.json` (`531 -> 530` entries). Every submodule under `apps/web/src/audio-director/` stays well below the `600` LOC ceiling (`115–566` LOC), preserves zero circular imports (verified by `layers` + `imports` checks), and preserves identical Rolldown chunking and cold-boot gzip sizes.

## Module Breakdown

| File | LOC | Responsibility |
| --- | ---: | --- |
| `apps/web/src/audio-director/boot.ts` | `566` | Public entrypoint `attachAudioDirector`, context/a11y/mute/unlock wiring, lazy shim imports, teardown |
| `apps/web/src/audio-director/options.ts` | `285` | `AttachAudioDirectorOptions`, `LightModuleLike`, `WorldgenHeightLike`, `AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK` |
| `apps/web/src/audio-director/runtime/context.ts` | `305` | Shared `EngineContext`, `EngineInputs`, `createEngineLauncher`, idle-stop guard |
| `apps/web/src/audio-director/runtime/session-state.ts` | `220` | `DirectorSessionState`, `createInitialEngineInputs`, `createDirectorSessionState`, `dispatchDocEvent`, `syncA11yToDirector` |
| `apps/web/src/audio-director/runtime/engine-registry.ts` | `210` | `createDirectorEngines`, `buildDirectorStatus`, `createDirectorController` (live handle getters) |
| `apps/web/src/audio-director/runtime/bloom-dispatch.ts` | `115` | `createBloomTrigger` (music bloom + guarded biome chime triggers) |
| `apps/web/src/audio-director/runtime/weather-cave-events.ts` | `370` | Weather, flash thunder, reduced-motion MQL/a11y, cave acoustics, and caves HUD bridges |
| `apps/web/src/audio-director/runtime/world-activity-events.ts` | `475` | Shelter/beacon, craft envelope, orbital/builders-gate, maglev transit, and excavation event bridges |
| `apps/web/src/audio-director/runtime/world-poll.ts` | `370` | Sim `view`/`repairs`/`discovery`/`survey` handlers, worldgen ground sampling, and `pollWorldState` |
| `apps/web/src/audio-director/runtime/ring-reset.ts` | `171` | `attachRingReset` (`app.onRingChange` per-ring state and engine reset) |

## Verification (`0` Chromium, Stage-1)

- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit` app + node tsconfigs)
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-director/ dev/default-boot-barrel.test.ts vite.config.test.ts src/audio/gesture-loaf.test.ts src/sound-mixer/sound-mixer.test.ts`: `28/28` test files, `75/75` tests passed
- `pnpm --filter @arcward/web build` + `checkBundleBudget` / `runPostBuildBundleBudget`: `ERRS=[]`, `BUDGET_OK=true` (`initialHtmlAndPreloadGz=72,626`, `onboardingBootGz=45,280`, `bootFeaturesGz=51,458`, `worldgenBootGz=7,349`, `frame1DefaultPassesGz=179,127`)
- `env -u CI pnpm check --strict --browser=none` (`24/24` repo checks including `layers`, `imports`, `dead-code`, `ratchets`, `no-model-names`)
