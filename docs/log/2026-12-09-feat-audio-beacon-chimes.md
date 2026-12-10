# 2026-12-09 — Spatial Landmark, Portal & Cairn Harmonic Resonance Synthesizer (`packages/audio/src/beacon-chimes/`)

**Author:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-audio-beacon-chimes`

## What changed

- Added `packages/audio/src/beacon-chimes/`:
  - `types.ts`: `BEACON_CHIMES_PROCESSOR_NAME` (`'arcward-beacon-chimes'`), `BEACON_CHIMES_MAX_SOURCES` (`4`), `BEACON_CHIMES_MAX_DISTANCE_M` (`600`), `BEACON_CHIMES_VACUUM_DENSITY` (`0.02`), `BEACON_CHIME_CATEGORIES` (`'ruin' | 'station' | 'cairn' | 'portal'`), `BEACON_CHIME_PENTATONIC_RATIOS`, sanitizers (sorting & keeping up to 4 nearest spatial sources), and pure `computeBeaconChimeVoice(source, airDensity, baseRootHz, reducedMotion)` computing smooth `0..600 m` proximity attenuation, constant-power stereo azimuth panning, gentle flyby Doppler pitch shift (`343 / (343 + v_r)`, softened under `reducedMotion`), and category-differentiated pentatonic harmonic timbres (`ruin` warm stone-bell, `station` crisp glass-alloy, `cairn` soft wooden marimba/chime, `portal` airy fifth+octave harmonic shimmer).
  - `engine.ts`: `BeaconChimesEngine` — zero-asset, zero-allocation deterministic 4-voice stereo procedural DSP engine with `45 ms` per-sample exponential ramps (zero zipper noise), exact `0.0000` airless fast-path silence (`airDensity <= 0.02`), exact `monoAudio` fold-down (`outL[i] === outR[i]`), WCAG `reducedMotion` calm mode, denormal flush, and C1 soft-knee limiter (`0.68..0.90`).
  - `worklet.ts`: `BeaconChimesProcessor` (`arcward-beacon-chimes`) with defensive nullish-options/message/closed-port/1-channel `#monoScratch`/`stop` guards.
  - `start.ts`: `AudioDirector`-compatible `startBeaconChimes(ctx, destination, opts)` (routes into `destination`, never closes caller `ctx`, cleans `loadedContexts` on `addModule` failure, resolves pending `statsWaiters` on `stop()`, emits `audio.beacon_chimes.init`).
  - `public.ts` & `beacon-chimes.test.ts` (7 unit/DSP/Doppler/pan/lifecycle/Rule-9 CPU tests).
- Updated `packages/audio/src/workbench.test.ts` (`NON_ENGINE_DIRS`), `packages/audio/src/worklets.test.ts` (`17/17` registered processors), and regenerated `packages/audio/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`.

## Verification & Rule-9 Measurements

- `node tools/check/src/cli.ts`: **15/15 PASS** (incl. `exports`, `layers`, `determinism`, `perf-now`, `ui-hygiene`).
- `./node_modules/.bin/biome check packages/audio/src/beacon-chimes packages/audio/src/workbench.test.ts packages/audio/src/worklets.test.ts packages/audio/src/index.ts`: **0 issues**.
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/audio --project node`: **52/52 files, 317/317 tests PASS** (`7/7` in `beacon-chimes.test.ts`, `17/17` worklet processors in `worklets.test.ts`).
- **Rule-9 AudioWorklet CPU budget (`@arcward/perfkit` `measureBudget`, 128-frame stereo quantum at 48 kHz, 4 simultaneous spatial voices):**
  - `raw = 0.0179 ms`, `normalised = 0.0179 ms` (`factor = 1.00`, real budget `< 0.25 ms`, `10×` CI guard `< 2.5 ms` — **14× headroom**).
