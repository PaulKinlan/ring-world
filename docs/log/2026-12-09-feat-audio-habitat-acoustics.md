# 2026-12-09 — Habitat & Biome Micro-Soundscape DSP (`packages/audio/src/habitat-acoustics/`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-audio-habitat-acoustics`
- **Track:** Audio Realism — O'Neill Enclosed Cylinder vs Open Ringworld Acoustics & Ring-Seeded Biome Micro-Ambience (`#3111`)

## What changed

Built a zero-allocation, deterministic, real-time procedural DSP module inside `packages/audio/src/habitat-acoustics/`:

1. **Deterministic ring-derived habitat acoustic profile (`types.ts`):**
   - `habitatProfileFromRing(ring)` derives `isEnclosedCylinder` (`ends === 'caps'`), radius- and banding-scaled `rt60S` (`1.4..3.8 s`), `earlyReflectionGain`, `airAbsorptionHz`, and ring-seeded avian & twilight chorus pitch signatures (`birdPitchScale`, `chorusPitchHz`). Open rings (`ends !== 'caps'`) and vacuum rings (`atmosphere.density <= 0.01`) yield exact `0` reverb gain and `0` RT60.
2. **Zero-allocation `HabitatAcousticsEngine` (`engine.ts`):**
   - **O'Neill Enclosed Cylinder Schroeder/FDN Reverb Tail:** 4-channel orthogonal Hadamard FDN with pre-allocated coprime prime-length delay lines (`547, 739, 983, 1307` @ 48 kHz, sample-rate scaled) and per-line one-pole air-absorption damping — strictly bypassed with `0` wet tail and `0` FDN CPU cost on open Ringworlds and vacuum.
   - **Biome-Coupled Micro-Ambience (zero audio assets/samples):**
     - Forest & meadow ring-seeded procedural birdsong chirps (2 pre-allocated syrinx slots, smooth FM pitch sweeps) + stereo bandpassed canopy leaf rustle.
     - Twilight cicada / cricket dusk chorus peaking naturally at `daylight` `0.06..0.48`.
     - High-altitude thin wind whistle engaging smoothly above `600 m` AGL and fading out in upper-slab vacuum.
     - Coastal shoreline surf wave hiss and sparse receding-wave pebble-roll transients.
     - Smooth storm ducking (`1 - 0.85 * stormIntensity`), WCAG `reducedMotion` modulation softening, stereo-to-mono fold-down, denormal flushing, and a C1 soft-knee limiter (`0.68..0.90`).
3. **AudioWorklet & `AudioDirector`-compatible host controller (`worklet.ts`, `start.ts`, `public.ts`):**
   - `HabitatAcousticsProcessor` (`arcward-habitat-acoustics`) with defensive nullish/multi-channel/closed-port guards, plus `startHabitatAcoustics(ctx, destination, opts)` connecting cleanly into any `AudioDirector.categoryInput(...)` without taking ownership of `ctx`.

## Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `exports`, `layers`, `perf-now`, `content-manifest`)
- `biome check` (`9` files): PASS (`0` errors, `0` warnings)
- `@arcward/audio tsc --noEmit`: PASS (`0` errors)
- `@arcward/audio` Node Vitest (`habitat-acoustics.test.ts`, `worklets.test.ts`, `workbench.test.ts`, `music.test.ts`, `bus.test.ts`): **5/5 files, 27/27 tests PASS (`1.42 s`)**
- Rule-9 CPU budget (`HabitatAcousticsEngine.processBlock`, 128 frames at 48 kHz, enclosed O'Neill cylinder 4-ch Hadamard FDN + all biome micro-ambience layers active via `measureBudget`): **`0.0110 ms` normalised** (`0.0110 ms` raw, `factor = 1.00`) vs `0.35 ms` real budget (`31.8×` headroom; `0.41%` of a `2.67 ms` audio render quantum).
