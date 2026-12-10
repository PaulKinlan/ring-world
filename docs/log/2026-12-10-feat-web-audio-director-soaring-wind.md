# 2026-12-10 — Wire Live M2/M6 `soaring-wind` (26th AudioWorklet) into `?flags=audio-director` (14th Live Worklet)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-director-soaring-wind`

## What changed
Wired the 26th registered procedural AudioWorklet (`arcward-soaring-wind`, `startSoaringWind`) as the **14th live procedural AudioWorklet** inside `?flags=audio-director` (`apps/web/src/audio-director/{types,boot,audio-director.test}.ts`):

1. **Pure Sample & Status Mapping (`apps/web/src/audio-director/types.ts`):**
   - Exported `AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN = 0.68`, `AudioDirectorSoaringWindStatus`, `BuildSoaringWindSampleInput`, `buildSoaringWindSample()`, and `resolveAudioDirectorSoaringWindStatus()`, plus `soaringWind` on `AudioDirectorStatus` and `AudioDirectorController`.
   - Enforces exact vacuum honesty (`airDensity = 0` on airless rings, `vacuumSilent: true` above `32 km` stratospheric cutoff) and stays strictly silent while grounded on foot (`airborne: false -> airspeedMps: 0`).
   - Derives thermal updraft lift from sunlit climb rate (or explicit flight-envelope telemetry) and cloud-deck moisture flutter across the `750..4,800 m` cloud band coupled with weather storm humidity.
2. **Live `AudioDirector` Wiring (`apps/web/src/audio-director/boot.ts`):**
   - Lazily starts `startSoaringWind` on user-gesture `unlock()`, routed into `director.categoryInput('craft')` (scaled by `AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN * prefs.effectsGain * mix.duckFactors.craft`, `0` when muted).
   - Bridges passive `doc -> win`-deduplicated `arcward:craft-flight-envelope` telemetry (airspeed, altitude, density, mounted/dismount, bank, thermal/cloud cues), triggers `triggerThermalGust()` once per atmospheric thermal/cloud entry (suppressed in vacuum and when muted), clears overrides on dismount, resets on `onRingChange`, falls back gracefully on rejected `AudioWorklet` ready, and tears down cleanly in `stop()`.
3. **Unit Tests (`apps/web/src/audio-director/audio-director.test.ts`):**
   - Covers temperate soaring vs grounded silence vs `>= 32 km` stratospheric roll-off vs airless ring vacuum, craft bus routing, `doc -> win` bubble deduplication, thermal gust onset + vacuum suppression, mute/unmute, dismount, `onRingChange` reset, rejected-worklet fallback, and full `stop()` teardown.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-director.test.ts`, `bundle-diet.test.ts`): **2/2 files, 20/20 PASS (`900 ms`)**
- `vite build`: **PASS (`2,052` modules, `1.16 s`)**
