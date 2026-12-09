# 2026-12-09 — 19th Procedural AudioWorklet: O'Neill Cylinder & Megastructure Spatial Acoustics (`packages/audio/src/cylinder-resonance/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-audio-cylinder-resonance`
**Scope:** `packages/audio/src/cylinder-resonance/**`, `packages/audio/src/{index.ts,workbench.test.ts,worklets.test.ts}`, `docs/log/2026-12-09-feat-audio-cylinder-resonance.md`

## What Was Built

Implemented the 19th registered procedural AudioWorkletProcessor in `@arcward/audio` (`CylinderResonanceEngine` + `CylinderResonanceProcessor`, processor name `arcward-cylinder-resonance`), bringing closed O'Neill cylinders (`Island Three`, `Rama`, Option B 3+3 banded) and pressurized megastructures to acoustic life without colliding with existing `packages/audio/src/habitat-acoustics/` (`#2516`):

- **`packages/audio/src/cylinder-resonance/types.ts`**:
  - `CYLINDER_RESONANCE_PROCESSOR_NAME = 'arcward-cylinder-resonance'`, `CYLINDER_RESONANCE_VACUUM_DENSITY = 0.02`.
  - Pure `isCylinderSNormInOptionBWindow(ends, bands, sNorm)` normalizing both even (`6`) and odd (`3`) Option B band counts (`stripCount = n % 2 === 0 ? n : n * 2`) identically to `packages/render/src/sky/oneill.ts`.
  - Pure `computeCylinderResonanceTargets(sample)` computing:
    1. **Habitat Coriolis Air-Circulation & Structural Sub-Bed (`coriolisBed`, `coriolisBaseHz`)**: scales fundamental structural hull pitch inversely with cylinder radius `R` (deeper on `8,000 m` Rama vs `3,200 m` Island Three) and energy with `gravityG` and `airDensity`.
    2. **Option B Glass Window-Strip vs Land-Strip Acoustic Shift (`windowShimmer` vs `landDampTone`)**: crystalline glass resonance over 60° Window Strips vs warm earth-damped tone over Land Strips.
    3. **Zero-G Axial-Hub Cavern Air (`axialCavernAir`)**: airy cathedral-like high-altitude spaciousness swelling smoothly across `altitudeM / radiusM ∈ [0.35, 0.95]`.
    4. Strict exact `0` targets on open rings (`ends === 'rim'`), airless vacuum (`airDensity <= 0.02`), `wrecked` cylinders, or muted `gain <= 0`.
- **`packages/audio/src/cylinder-resonance/engine.ts`**:
  - Zero-asset, zero-allocation deterministic stereo DSP (`CylinderResonanceEngine`, xorshift32 PRNG, zero `Math.random()`) with `45 ms` exponential parameter de-zippering, dual-detuned Coriolis sub-bed + 2-pole lowpass air circulation, SVF earth-damped land warmth, crystalline glass overtone shimmer + bandpass mullion air, cathedral zero-G axial air, exact `0.0000` silent fast-path, exact `monoAudio` fold-down (`outL[i] === outR[i]`), WCAG `reducedMotion` LFO freeze, subnormal denormal flush, and C1 soft-knee limiter (`0.68..0.90`).
- **`packages/audio/src/cylinder-resonance/worklet.ts` & `start.ts`**:
  - `CylinderResonanceProcessor` (`arcward-cylinder-resonance`, 19th worklet) with defensive closed-port isolation & 1-channel `#monoScratch` mixdown; `AudioDirector`-compatible `startCylinderResonance(ctx, destination, opts)` (never closes caller `AudioContext`, evicts rejected `addModule` promises, stops created node on `connect()` throw, resolves pending `statsWaiters` on idempotent `stop()`, emits `audio.cylinder_resonance.init`).
- **`packages/audio/src/{index.ts,workbench.test.ts,worklets.test.ts}`**:
  - Regenerated public barrel exports via `exports-cli.ts`, added `'cylinder-resonance'` to `NON_ENGINE_DIRS`, and registered the 19th AudioWorkletProcessor.

## Verification & Measurements

- **Format / Lint:** `./node_modules/.bin/biome check` on all 9 touched files — PASS (`0` issues).
- **Typecheck:** `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` — PASS (`0` errors).
- **Unit & Integration Tests:** `./node_modules/.bin/vitest run --root packages/audio --project node` — PASS (`54/54` files, `331/331` tests; `cylinder-resonance.test.ts` `7/7`, `worklets.test.ts` `19/19` processors).
- **Rule-9 AudioWorklet CPU Budget (`@arcward/perfkit` `measureBudget`, 128-frame stereo @ 48 kHz):**
  - Target real budget: `< 0.25 ms` per 128-frame block (`2.5 ms` 10x CI guard).
  - Measured: **`0.0186 ms` raw / `0.0186 ms` normalised (`factor=1.00`)** — **~13.4x below real budget**.
- **Workspace Invariants:** `node tools/check/src/cli.ts` — PASS (`16/16`).
