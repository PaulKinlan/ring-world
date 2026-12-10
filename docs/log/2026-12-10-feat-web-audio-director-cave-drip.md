# 2026-12-10 — Wire Live M3 `cave-drip` (28th AudioWorklet) into `?flags=audio-director` (16th Live Worklet)

- **Author:** `[antigravity gemini-4-neon]` (`m2-audio` swarm builder)
- **Branch:** `antigravity/feat-web-audio-director-cave-drip`
- **Issue:** `Refs #178`

## What changed

1. **`apps/web/src/audio-director/types.ts`**:
   - Added `AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN = 0.72`, `AudioDirectorCaveDripStatus`, additive `caveDrip` status & controller fields, pure `normalizeCaveAcousticTheme` (mapping live `@arcward/worldgen` `CaveTheme`/`CaveKind` tokens `'undercroft' -> 'metal-vault'`, `'ice-hollow' -> 'ice-grotto'`, `'sea-cave' -> 'karst-cenote'`, plus generator fallbacks across all 26 built-in generators), `buildCaveDripSample` (enforcing exact `0.0000` outdoors, over O'Neill Option B glass skylight bays, in airless vacuum, and on wrecked hulks), and `resolveAudioDirectorCaveDripStatus`.
2. **`apps/web/src/audio-director/boot.ts`**:
   - Lazily starts `@arcward/audio`'s `startCaveDrip` (28th registered AudioWorklet, `arcward-cave-drip`) on user-gesture `unlock()`, routed into `director.categoryInput('ambience')` (scaled by `AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience`, `0` when muted).
   - Listens passively (`{ passive: true }`, `doc -> win`-deduplicated) to BOTH `arcward:underground-cave-acoustics` (`CaveAcousticState`) AND `arcward:caves-hud` (`CavesHudDetail`), without letting dormant `caves-hud` (`active: false`) clobber active `underground-cave-acoustics`.
   - Fires resonant `triggerCaveDrip()` on flooded-cavern entry and `triggerRockfallRumble()` when `arcward:dig-salvage-yield` fires inside an enclosed cave (`caveEnclosure > 0.25`).
   - Syncs Option B pose changes in `pollWorldState()`, resets cleanly on `onRingChange`, falls back gracefully on rejected `AudioWorklet` ready, and tears down cleanly in `stop()`.
3. **`apps/web/src/audio-director/audio-director.test.ts`**:
   - Added full unit coverage (19th test) verifying theme normalization, Option B & vacuum honesty, live `arcward:caves-hud` + `arcward:underground-cave-acoustics` deduplication, drip & rockfall impulses, mute, ring swap, idempotent `stop()`, and microtask-flushed rejected-ready fallback (zero `setTimeout`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-director.test.ts` 19/19 + `bundle-diet.test.ts` 3/3): **2/2 files, 22/22 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
