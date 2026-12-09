# 2026-12-09 — 20th Procedural AudioWorklet: `packages/audio/src/volcanic-geothermal/` (`arcward-volcanic-geothermal`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-audio-volcanic-geothermal`
**Scope:** `packages/audio/src/volcanic-geothermal/{types,engine,worklet,start,public,volcanic-geothermal.test}.ts`, `packages/audio/src/{index.ts,worklets.test.ts,workbench.test.ts}`, `docs/log/2026-12-09-feat-audio-volcanic-geothermal.md`

## What Was Built

Added Arcward's **20th registered procedural AudioWorkletProcessor** (`arcward-volcanic-geothermal`) synthesizing geothermal steam vents, hydrothermal spring bubble pops, and a warm deep caldera sub-tremor bed with zero external audio assets and zero per-frame allocations:

- **`packages/audio/src/volcanic-geothermal/types.ts`**:
  - `VOLCANIC_GEOTHERMAL_PROCESSOR_NAME = 'arcward-volcanic-geothermal'`, `VOLCANIC_GEOTHERMAL_VACUUM_DENSITY = 0.02`, `VOLCANIC_GEOTHERMAL_MAX_ALT_M = 320`, `VOLCANIC_GEOTHERMAL_MAX_BUBBLES = 6`.
  - Generator biome gating (`resolveVolcanicGeothermalBiomeMode`): `'caldera-rich'` on `volcanic-caldera-v1`, `'selective'` on basalt/canyon/karst/canonical rings, and `'inactive'` (`0`) on glaciers, atolls/oceans, deltas, and arid flats (`glacial-icecap-v1`, `coral-atoll-v1`, `archipelago-v1`, `braided-delta-v1`, `desert-dunes-v1`, `mesa-buttes-v1`).
  - O'Neill Option B glass window-strip suppression (`isVolcanicGeothermalInOptionBWindow`) normalizing both even (`bands: 6`) and odd (`bands: 3`) specs identically to `3L+3W`, plus strict zeroing on airless vacuum (`density <= 0.02`), `wrecked`, `submerged`, open ocean (`oceanFraction >= 0.85 && groundH <= 2`), high altitude (`>= 320 m` AGL), and `gain <= 0`.
- **`packages/audio/src/volcanic-geothermal/engine.ts`**:
  - Pure deterministic zero-alloc stereo DSP (`xorshift32` PRNG, zero `Math.random()`, `45 ms` one-pole de-zippering, `flushDenormal`, C1 soft-knee limiter capped at `0.92`, exact `0.0000` silent fast-path, exact `monoAudio` fold-down, WCAG `reducedMotion` LFO freeze):
    1. **Pressurized Fumarole Steam Jet**: dual stereo Chamberlin SVF bandpass filters (`1,120 Hz` body + `2,950 Hz` nozzle hiss) modulated by a slow stereo pressure-surge LFO (frozen when `reducedMotion: true`).
    2. **Hydrothermal Spring Bubble Pops**: preallocated 6-voice damped rising-pitch sinusoidal resonant plops (`195–590 Hz` + `+35%` surface chirp) with soft stereo pan spread.
    3. **Deep Caldera Sub-Tremor Bed**: warm 2-pole low-pass geological rumble (`58 Hz`) blended with gentle bedrock harmonic resonance (`36 Hz` + `54 Hz`, tectonic swell frozen when `reducedMotion: true`).
- **`packages/audio/src/volcanic-geothermal/{worklet,start,public}.ts`**:
  - `VolcanicGeothermalProcessor` registered via `registerProcessor('arcward-volcanic-geothermal', ...)` (survives nullish options/messages, closed-port `stats`, mono/multi-channel outputs, and returns `false` after `{ type: 'stop' }`).
  - `AudioDirector`-compatible `startVolcanicGeothermal(ctx, destination, opts)` (never closes caller `ctx`, evicts rejected `addModule`, cleans up on `connect()` throw, resolves pending `statsWaiters` on idempotent `stop()`, reports telemetry via `obs`).
- **`packages/audio/src/{index.ts,worklets.test.ts,workbench.test.ts}`**:
  - Regenerated `@arcward/audio` public exports (`gen-exports`), registered **20/20** processors in `worklets.test.ts`, and added `'volcanic-geothermal'` to `NON_ENGINE_DIRS` in `workbench.test.ts`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/volcanic-geothermal/ packages/audio/src/worklets.test.ts packages/audio/src/workbench.test.ts packages/audio/src/index.ts`: **PASS (`9` files, `0` issues)**.
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **PASS (`0` errors)**.
- `./node_modules/.bin/vitest run --root packages/audio --project node`: **PASS (`55/55` files, `335/335` tests, `20/20` worklets, `6.41 s`)**.
- **Rule-9 128-frame CPU benchmark (`@arcward/perfkit` `measureBudget`)**: `raw=0.0133 ms`, `normalised=0.0058 ms` (`factor=2.52`, real budget `< 0.25 ms`, `10x` CI guard `2.5 ms`).
- `node tools/check/src/cli.ts`: **PASS (`16/16`)**.
