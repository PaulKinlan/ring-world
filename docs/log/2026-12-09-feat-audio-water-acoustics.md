# 2026-12-09 — Procedural Underwater Hydrophone, Bubble Percolation & Waterfall Cascade Synthesizer (`packages/audio/src/water-acoustics/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-audio-water-acoustics`
**Scope:** `packages/audio/src/water-acoustics/*`, `packages/audio/src/index.ts`, `packages/audio/src/workbench.test.ts`, `packages/audio/src/worklets.test.ts`, `docs/log/2026-12-09-feat-audio-water-acoustics.md`

## What Was Built

Implemented a zero-asset, zero-allocation procedural aquatic soundscape synthesizer (`WaterAcousticsEngine` + `WaterAcousticsProcessor` `arcward-water-acoustics`, 18th registered AudioWorkletProcessor in `@arcward/audio`) covering underwater immersion and above-water shoreline/waterfall acoustics:

- **`packages/audio/src/water-acoustics/types.ts`**:
  - `WATER_ACOUSTICS_PROCESSOR_NAME = 'arcward-water-acoustics'`, `WATER_ACOUSTICS_VACUUM_DENSITY = 0.02`, `WATER_ACOUSTICS_SUBMERGED_ALT_M = -0.25`.
  - `WaterAcousticsSample`, `WaterAcousticsTargets`, `WaterAcousticsStats`, sanitizers (`sanitizeWaterAcousticsSample`, `mergeWaterAcousticsSample`), and pure `computeWaterAcousticsTargets(sample)` separating:
    - **Submerged hydrophone regime** (`submerged || altitudeM <= -0.25`): deep pressure hydrophone rumble (`hydrophoneRumble`), Minnaert bubble percolation rate (`bubbleRate`), and distant harmonic oceanic whale/leviathan sub-calls (`whaleCall`, silenced automatically on wrecked rings or shallow water).
    - **Above-water shoreline & cascade regime**: gentle coastal wave-lap surge (`waveLap`) and stereo directional waterfall/cascade mist & tumbling body (`cascadeHiss`, `cascadePan`).
    - Strict exact `0` targets on airless rings (`atmosphereDensity < 0.02`), dry inland poses, O'Neill Option B glass window strips (`inOptionBWindow`), or muted state.
- **`packages/audio/src/water-acoustics/engine.ts`**:
  - `WaterAcousticsEngine` with deterministic xorshift32 PRNG, `45 ms` exponential parameter smoothing (zero zipper noise across abrupt dive/surface/airless transitions), 2-pole lowpass underwater hydrophone pressure rumble, 3 pooled Minnaert rising-pitch bubble-pop slots, 1 distant harmonic sub-call voice, dual-phase shoreline wave-lap LFO, stereo SVF waterfall droplet-hiss + tumbling low-mid body, exact `0.0000` silent fast-path, exact `monoAudio` fold-down (`outL[i] === outR[i]`), WCAG `reducedMotion` calm dampening, subnormal denormal flush, and C1 soft-knee limiter (`0.68..0.90`).
- **`packages/audio/src/water-acoustics/worklet.ts`**:
  - `WaterAcousticsProcessor` (`arcward-water-acoustics`) with defensive closed-port isolation, 1-channel `#monoScratch` mixdown, extra-channel mirror, and clean `stop` shutdown (`return false`).
- **`packages/audio/src/water-acoustics/start.ts`**:
  - `AudioDirector`-compatible `startWaterAcoustics(ctx, destination, opts)` host controller (never closes caller `AudioContext`, evicts rejected `addModule` promises from `loadedContexts` for clean retry, resolves pending `statsWaiters` on `stop()`, emits `audio.water_acoustics.init` telemetry via `obs`).
- **`packages/audio/src/water-acoustics/public.ts` & `packages/audio/src/index.ts`**:
  - Clean public exports regenerated via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`.
- **`packages/audio/src/worklets.test.ts` & `packages/audio/src/workbench.test.ts`**:
  - Registered `./water-acoustics/worklet.ts` (18th AudioWorkletProcessor) and added `'water-acoustics'` to `NON_ENGINE_DIRS`.

## Verification & Measurements

- **Typecheck:** `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` — PASS (`0` errors).
- **Format / Lint:** `./node_modules/.bin/biome check` on touched files — PASS (`0` issues).
- **Unit & Integration Tests:** `./node_modules/.bin/vitest run --root packages/audio --project node` — **53/53 test files, 324/324 tests PASS** (`src/water-acoustics/water-acoustics.test.ts`: 7/7 PASS; `src/worklets.test.ts`: 4/4 PASS, 18/18 processors verified).
- **Rule-9 AudioWorklet CPU Budget (`@arcward/perfkit` `measureBudget`, 128-frame stereo @ 48 kHz):**
  - Target real budget: `< 0.25 ms` per 128-frame block (`2.5 ms` 10x CI guard).
  - Measured: **`0.0131–0.0136 ms` raw / `0.0131–0.0136 ms` normalised (`factor=1.00`)** — **~18.4x below real budget**.
- **Workspace Check:** `node tools/check/src/cli.ts` — verified `16/16` PASS.
