# 2026-12-10 — Core Default-On Bare-`/` Audio Hardening (`apps/web/src/audio/**`: Wrecked Hulk Silence, Option B Glass-Bay Honesty & A11y Bridge Guards)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-web-audio-core-wrecked-optionb-a11y`
- **Scope:** Strictly `apps/web/src/audio/{soundscape-params.ts,world-probe.ts,a11y-bridge.ts,soundscape-params.test.ts,world-probe.test.ts,a11y-bridge.test.ts}` + this log file.

## What was fixed

Hardened Arcward's core default-on bare-`/` procedural audio pipeline (`apps/web/src/audio/**`):

1. **Wrecked hulk silence, nullish safety & Option B glass-bay honesty (`soundscape-params.ts`):**
   - `computeSoundscapeSnapshotParams` now enforces exact `0` atmospheric soundscape (`airDensity`, `submerged`, `waterProximity`, `waterfallProximity`, `foliageRustle`, `biomeChorus`, `shelter`, `cliffEcho`, `enclosure`, `caveDepth`, `dripActivity`, `craftAirspeed`, `hallResonance`) on `wrecked` hulks and airless worlds (`<= 0.005`), and guards nullish `spec.atmosphere` / `light` and non-finite `airThicknessM` / `yawRad` / `speedMps`.
   - Suppresses terrestrial ocean, shore, waterfall, foliage, chorus, and subterranean cave layers over O'Neill Option B transparent glass strips (including no-probe fast paths) while preserving `airDensity`, `rimProximity`, `craftAirspeed`, and `hallResonance` (structural glazing reflections).

2. **Case-insensitive Option B generator normalization & glass-bay water/cliff suppression (`world-probe.ts`):**
   - Normalized `spec.generator` via `.trim().toLowerCase() === 'oneill-banded-v1'` in `resolveOneillOptionBWindowPairs`.
   - Suppressed coastal surf, submersion, waterfalls, canyon shelter, and cliff echoes on O'Neill Option B glass strips (`onOptionBWindow === true`) so transparent glass bays resolve cleanly to `'foundation'` footsteps with zero phantom water/cliff ambience.

3. **Storage payload cap & `Object.hasOwn` prototype-key safety (`a11y-bridge.ts`):**
   - Exported `MAX_AUDIO_A11Y_PREFS_BYTES = 4_096` and rejected oversized `localStorage` payloads before `JSON.parse`.
   - Replaced bare property reads in `normalizeAudioA11yPreferences`, `onSettingsHydrate`, and `onMuteEvent` with `Object.hasOwn(...)` checks.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/audio/`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/audio/` + `src/flags/audio-soundscape.test.ts` + `src/skeleton/bundle-diet.test.ts`): ALL PASS
- `./node_modules/.bin/vite build apps/web`: PASS
