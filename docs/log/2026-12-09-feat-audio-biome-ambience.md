# 2026-12-09 — Procedural Zero-Asset Biome Soundscape Engine (`packages/audio/src/biome-ambience/`)

**Author:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-audio-biome-ambience`

## What changed

- Added `packages/audio/src/biome-ambience/`:
  - `types.ts`: `BIOME_AMBIENCE_PROCESSOR_NAME` (`'arcward-biome-ambience'`), `BIOME_AMBIENCE_VACUUM_DENSITY` (`0.02`), `BIOME_COASTAL_BAND_M` (`35`), `BIOME_ALPINE_START_M` (`1_200`), `BIOME_AXIAL_HUM_MIN_FRAC` (`0.35`), `BiomeAmbienceSample`, `BiomeAmbienceTargets`, `BiomeAmbienceStats`, sanitizers, and pure `computeBiomeAmbienceTargets(sample)` computing clamped `[0, 1]` targets for all 5 procedural biome layers:
    1. **Coastal Surf & Ocean Wash** (`|altitudeM| < 35 m` & `|groundH| < 35 m`, scaled by `oceanFraction` & wind; strictly muted over dry inland or O'Neill Option B windows).
    2. **Forest Canopy Rustle** (scaled by `forestDensity`, AGL height fade, and wind; muted over Option B windows).
    3. **High-Altitude Alpine Wind & Thermal Hush** (`altitudeM > 1,200 m`, thinning smoothly at extreme altitude with `airDensity`).
    4. **Dawn/Dusk Distant Avian Chorus & Crickets** (peaks around twilight/dawn; silenced at `> 1,200 m`, `wrecked`, `submerged`, or Option B windows).
    5. **O'Neill Axial Interior Hum** (subtle low-mid air-circulation resonance when `ends === 'caps'` and `altitudeM > 0.35 * radiusM`).
  - `engine.ts`: `BiomeAmbienceEngine` — deterministic, zero-asset, zero-allocation stereo procedural DSP engine with 45 ms per-sample exponential parameter ramps (zero zipper noise), dual-phase coastal surf pink/brown surge, SVF canopy rustle, narrowband alpine ridge whistle, 2-slot frequency-gliding avian chirps + twilight cricket stridulation, warm low-mid axial hum (`72 / 144 / 216 Hz`), exact `0.0000` airless fast-path silence (`airDensity <= 0.02`), exact `monoAudio` fold-down (`outL[i] === outR[i]`), WCAG `reducedMotion` calm mode, denormal flush, and C1 soft-knee limiter (`0.68..0.90`).
  - `worklet.ts`: `BiomeAmbienceProcessor` (`arcward-biome-ambience`) with defensive nullish-options/message/closed-port/1-channel `#monoScratch`/`stop` guards.
  - `start.ts`: `AudioDirector`-compatible `startBiomeAmbience(ctx, destination, opts)` (routes directly into `destination` / `director.categoryInput('ambience')`, never closes caller `ctx`, resolves pending `statsWaiters` on `stop()`, emits `audio.biome_ambience.init`).
  - `public.ts` & `biome-ambience.test.ts`: clean public barrel and 10 comprehensive unit/DSP/lifecycle/budget tests.
- Updated `packages/audio/src/workbench.test.ts` (`NON_ENGINE_DIRS`), `packages/audio/src/worklets.test.ts` (16 registered processors), and regenerated `packages/audio/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`.

## Verification & Rule-9 Measurements

- `node tools/check/src/cli.ts`: **15/15 PASS** (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest).
- `./node_modules/.bin/biome check packages/audio/src/biome-ambience packages/audio/src/workbench.test.ts packages/audio/src/worklets.test.ts packages/audio/src/index.ts`: **0 issues**.
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/audio --project node`: **51/51 test files, 310/310 tests PASS** (including `10/10` in `biome-ambience.test.ts` and `16/16` processors in `worklets.test.ts`).
- **Rule-9 AudioWorklet CPU budget (`@arcward/perfkit` `measureBudget`, 128-frame stereo quantum at 48 kHz, all 5 layers active):**
  - `raw = 0.0095 ms`, `normalised = 0.0095 ms` (`factor = 1.00`, real budget `< 0.25 ms`, `10×` CI guard `< 2.5 ms` — **26× headroom**).
