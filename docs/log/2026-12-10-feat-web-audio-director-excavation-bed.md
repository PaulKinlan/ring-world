# 2026-12-10 — Wire Live M5 `excavation-bed` (27th AudioWorklet) into `?flags=audio-director` (15th Live Worklet)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-director-excavation-bed`

## What changed
Wired the 27th registered procedural AudioWorklet (`arcward-excavation-bed`, `startExcavationBed`) as the **15th live procedural AudioWorklet** inside `?flags=audio-director` (`apps/web/src/audio-director/{types,boot,audio-director.test}.ts`):

1. **Live Wire-Contract Normalization & Pure Sample/Status Mapping (`apps/web/src/audio-director/types.ts`):**
   - Exported `AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN = 0.72`, `EXCAVATION_ACTIVITY_DECAY_MS = 1_800`, `normalizeDigStratum()` (mapping live `WebDigStratum` kebab-case `'builder-alloy'` -> `'builderAlloy'`), `AudioDirectorExcavationStatus`, `BuildExcavationBedSampleInput`, `buildExcavationBedSample()`, and `resolveAudioDirectorExcavationStatus()`, plus `excavation` on `AudioDirectorStatus` and `AudioDirectorController`.
   - Enforces vacuum honesty: `airDensity = 0` on airless rings mutes airborne dust scatter while preserving attenuated solid-conducted tool vibration & builder-alloy fifth resonance while actively digging.
2. **Live `AudioDirector` Wiring (`apps/web/src/audio-director/boot.ts`):**
   - Lazily starts `startExcavationBed` on user-gesture `unlock()`, routed into `director.categoryInput('footsteps')` (scaled by `AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN * prefs.effectsGain * mix.duckFactors.footsteps`, `0` when muted).
   - Bridges passive `doc -> win`-deduplicated `arcward:dig-salvage-yield` (`DigSalvageYieldDetail`) -> updates stratum/depth/intensity and fires `triggerFractureBurst(stratum, strength, 0)` when unmuted.
   - Bridges passive `doc -> win`-deduplicated `arcward:digging-state` (`lastReason === 'option-b-window'`) -> fires `triggerGlassGuardPing(strength, 0)` (`880 Hz + 1,318.5 Hz` crystalline fifth) when digging is blocked on an O'Neill Option B structural glass bay.
   - Decays `digIntensity` cleanly back to `0` (`0.0000` idle fast-path silence) after `EXCAVATION_ACTIVITY_DECAY_MS` (`1,800 ms`) on `sampleNow()` / poll, resets on `onRingChange`, falls back gracefully on rejected `AudioWorklet` ready, and tears down cleanly in `stop()`.
3. **Unit Tests (`apps/web/src/audio-director/audio-director.test.ts`):**
   - Covers kebab-case `'builder-alloy'` normalization, temperate vs vacuum digging targets, `footsteps` bus routing, `doc -> win` deduplication across both digging events, Option B glass-guard ping + non-glass filtering, `EXCAVATION_ACTIVITY_DECAY_MS` idle decay, mute/unmute, `onRingChange` reset, rejected-worklet fallback, and full `stop()` teardown.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-director.test.ts` 18/18, `bundle-diet.test.ts` 3/3): **2/2 files, 21/21 PASS (`1.64 s`)**
- `vite build`: **PASS (`2,086` modules, `1.14 s`)**
