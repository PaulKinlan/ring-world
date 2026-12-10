# 2026-12-09 — `?flags=audio-director`: Unified `AudioDirector`, Ring-Seeded Ambient Music & `AcousticCueBus` Bridge

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-audio-director-flag`

## Summary (Concept Sweep Lens 3 #1c)
Wires the newly merged `@arcward/audio` unified `AudioDirector` (`#2394`) and ring-seeded generative ambient music layer (`#2407`) cleanly into `apps/web` behind `?flags=audio-director` (zero eager cold-boot bundle overhead on bare `/`, zero `packages/core` or lockfile edits):

- `apps/web/src/flags/audio-director.ts`: lazy-loaded `FeatureFlag` (`name: 'audio-director'`, auto-discovered by Flag Hub & `skeleton/flags.ts`), capturing any early user gesture before the dynamic chunk resolves, with zero static value imports of `@arcward/{audio,light,worldgen,ui,sim}`.
- `apps/web/src/audio-director/types.ts`: pure constants, status/controller interfaces, `acousticCueToCaptionDetail()` directional yaw-relative projection (`left` / `center` / `right`), `detectEclipseTransition()` shadow-square onset detector, `windSpeedToIntensity()`, and collision-free `Alt+Shift+D` `#5106` hotkey guard (`shouldToggleAudioDirectorMute`).
- `apps/web/src/audio-director/boot.ts`: `attachAudioDirector(app, opts?)`:
  - Connects `getSharedAudioDirector()` + `createAmbientMusicController(director.context, ...)` to live `RingSpec` (updating musical DNA on `app.onRingChange` and resetting earned-moment / eclipse trackers).
  - Triggers gentle earned blooms on `dawn` (post-night), `eclipse` (sunlit -> shadow-square transition), `arch-rise` (first high-ground upward arch gaze), `overlook` (`sim` `discovery`), and `horizon` (`sim` `survey`).
  - Reacts to live `arcward:weather` (`windSpeedMps` -> `windIntensity`, storm/gale ducking), `arcward:underground-cave-acoustics` (`enclosure`), `@arcward/light` (`daylight`, `eclipse`), and `a11y-settings` (`monoAudio`, `ambienceGain`, `effectsGain`, `uiGain`) across both `AudioDirector` and `AmbientMusicController`.
  - Bridges every `AcousticCue` emitted on `director.cues` to `AUDIO_CAPTIONS_CUE_EVENT` (`arcward:audio-soundscape-cue`) for WCAG 2.2 AA directional captions.
  - Exposes lightweight status/mute controls via `window.__arcwardAudioDirector`, `arcward:audio-director-status`, collision-free `Alt+Shift+D`, and idempotent `stop()`.
- `apps/web/src/audio-director/audio-director.test.ts`: comprehensive Node unit test suite.

## Verification
- `pnpm exec biome check apps/web/src/audio-director/ apps/web/src/flags/audio-director.ts`: 4 files, 0 issues.
- `node tools/check/src/cli.ts`: 14/14 repo checks PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`).
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` & `-p tsconfig.node.json`: PASS (`0` errors).
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-director/audio-director.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts`: 3/3 files, 12/12 tests PASS (`983 ms`).
- `pnpm --filter @arcward/web exec vite build`: PASS (`982` modules transformed, `~1.2 s`).
