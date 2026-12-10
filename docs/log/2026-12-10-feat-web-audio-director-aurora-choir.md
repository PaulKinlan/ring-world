# 2026-12-10 — Live M3/M6 `aurora-choir` (17th Procedural AudioWorklet) in `?flags=audio-director`

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-web-audio-director-aurora-choir`
- **Scope:** Strictly `apps/web/src/audio-director/{types.ts,boot.ts,audio-director.test.ts}` + this log file.

## What was built

Wired `@arcward/audio`'s 29th procedural AudioWorklet (`aurora-choir`, `arcward-aurora-choir`, landed in PR `#3756`) as the **17th live procedural AudioWorklet** inside `?flags=audio-director`:

1. **Pure deterministic telemetry & Option B skylight honesty (`apps/web/src/audio-director/types.ts`):**
   - Added `AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN = 0.62`, `AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS = 15_000`, and `AudioDirectorAuroraChoirStatus` on `AudioDirectorStatus` + `auroraChoir: AuroraChoirHandle | null` on `AudioDirectorController`.
   - Added `resolveAuroraChoirMode` selecting `'eclipse-corona'` during shadow-square eclipses (`eclipseDepth >= 0.25`), `'relay-harmonic'` during Builders' Gate / orbital approach or `orbital-ring-v1`, `'fjord-phosphor'` on `bioluminescent-fjords-v1`, and `'polar-curtain'` otherwise.
   - Added `buildAuroraChoirSample` and `resolveAudioDirectorAuroraChoirStatus`:
     - Uses live daylight (`nightFactor = 1 - daylight`), eclipse totality, rimwall proximity (`|u| / (widthM/2)`), altitude, subterranean cave occlusion (`caveEnclosure`), and Builders' Gate proximity (`gateProximity` / `gateApproach01`).
     - Supports defaulted O'Neill Option B (`oneill-banded-v1` with omitted `bands` -> `3L+3W`) skyward harmonic transmission (`inOptionBWindow = true`, `windowTransmission = 1.15` under glass skylight bays; `1.0` on land strips).
     - Enforces exact `0.0000` silence in airless vacuum (`atmosphere.density <= 0.005`), on `condition: 'wrecked'` hulks, and during serene midday (`daylight > 0.94 && eclipse <= 0.12`).

2. **Live lifecycle, triggers & teardown (`apps/web/src/audio-director/boot.ts`):**
   - Lazily starts `startAuroraChoir` on first user gesture `unlock()`, routed into `director.categoryInput('ambience')` with graceful rejected-`ready` fallback.
   - Fires `triggerEclipseChime` on earned shadow-square eclipse transitions (`triggerBloom('eclipse')`) and cooldown-guarded `triggerCoronaGlint` (15 s with clock-rebase guard) on aurora storm onset surges.
   - Syncs on world light polls, `a11y-settings` mix/mute/reduced-motion updates, `arcward:underground-cave-acoustics` / `arcward:caves-hud` occlusion, `arcward:system-space-render` (`gateApproach01`, clearing cleanly when `active === false`), `onRingChange` (`reset()` + re-sync), and idempotent `stop()`.

3. **Verification (`apps/web/src/audio-director/audio-director.test.ts`):**
   - `biome check apps/web/src/audio-director/`: 3 files, 0 issues
   - `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
   - `node tools/check/src/cli.ts`: 17/17 PASS
   - `@arcward/web` Node Vitest (`audio-director.test.ts` 20/20 + `bundle-diet.test.ts` 3/3): 2/2 files, 23/23 PASS
   - `./node_modules/.bin/vite build apps/web`: PASS
