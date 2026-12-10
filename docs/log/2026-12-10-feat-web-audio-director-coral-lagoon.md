# 2026-12-10 — Wire `coral-lagoon` as 21st LIVE Procedural AudioWorklet in `?flags=audio-director`

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-web-audio-director-coral-lagoon`
- **Owns:** `apps/web/src/audio-director/{types.ts,boot.ts,audio-director.test.ts}`

## What Changed

1. **`apps/web/src/audio-director/types.ts`:**
   - Exported `AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN = 0.66`, `AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS = 18_000`, `AudioDirectorCoralLagoonStatus`, `BuildCoralLagoonSampleInput`, `resolveCoralLagoonMode(spec)`, `buildCoralLagoonSample(input)`, and `resolveAudioDirectorCoralLagoonStatus(active, sample, precomputed?)`.
   - Added `coralLagoon: AudioDirectorCoralLagoonStatus` to `AudioDirectorStatus` (matching Sound Mixer v10 `#4168` 1:1) and `coralLagoon: CoralLagoonHandle | null` to `AudioDirectorController`.
   - Curated generator mapping (`resolveCoralLagoonMode`): `'coral-atoll-v1'` -> `'atoll-reef'`, `'bioluminescent-fjords-v1'` -> `'biolum-shoal'`, `'archipelago-v1'` -> `'tide-pool'`, `'sea-stacks-v1'` -> `'kelp-cove'`, non-reef -> `null` (`lagoonPresence = 0`).
   - Vacuum, wrecked-hulk, O'Neill Option B skylight window (both explicit `bands` and defaulted `'oneill-banded-v1'`), deep underwater (`heightM < -2.5 m`), and high AGL (`> 120 m` tapering to `0` at `340 m`) honesty guaranteed.
2. **`apps/web/src/audio-director/boot.ts`:**
   - Wired `startCoralLagoon` lazily on `unlock()` into `director.categoryInput('ambience')` (with optional injectable `opts.startCoralLagoon` factory for testing and graceful rejected-`ready` fallback).
   - Synchronized `coral-lagoon` on weather, wind, storm, cave occlusion, a11y preferences (`ambienceGain`, `mono`, `reducedMotion`), poll ticks, and ring swaps (calling `reset()` on ring swap and `stop()` on teardown).
   - Fired automatic reef arrival snapping-shrimp bursts (`triggerShrimpSnap`) on `prevLagoonPresence < 0.35 -> >= 0.55` with `18 s` cooldown, and rising reef bubble pops (`triggerReefBubble`) on earned `'dawn'`, `'arch-rise'`, and `'overlook'` blooms inside active non-vacuum/non-Option-B lagoons.
3. **`apps/web/src/audio-director/audio-director.test.ts`:**
   - Added end-to-end 21st-worklet integration coverage for curated mode mapping, Option B defaulted & banded glass silence, vacuum/wrecked silence, deep underwater & high-AGL rolloff, live ambience bus routing, weather wind sync, dawn bloom `triggerReefBubble`, cave emergence `triggerShrimpSnap`, `reducedMotion`, ring swap `reset()`, idempotent `stop()`, and rejected-`ready` graceful fallback.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio-director/`: 3 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/audio-director/ src/sound-mixer/ src/skeleton/bundle-diet.test.ts`): 3/3 files, 39/39 PASS
- `./node_modules/.bin/vite build apps/web`: PASS
