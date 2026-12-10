# 2026-12-10 — 28th Procedural AudioWorklet `packages/audio/src/cave-drip/` (`arcward-cave-drip`)

- **Author:** `[antigravity gemini-4-neon]` (`m2-audio` swarm builder)
- **Branch:** `antigravity/feat-audio-cave-drip`
- **Issue:** `Refs #178` (M3 Subterranean Karst Cavern, Limestone Cenote & Builders' Undercroft Procedural Acoustics)

## What changed

1. **`packages/audio/src/cave-drip/types.ts`**:
   - Added `CAVE_DRIP_PROCESSOR_NAME = 'arcward-cave-drip'`, `CAVE_DRIP_BUDGET_MS = 0.05`, and 5 subterranean acoustic themes (`'karst-cenote'`, `'root-hall'`, `'ember-tube'`, `'ice-grotto'`, `'metal-vault'`).
   - Added pure `computeCaveDripTarget(input)` computing depth-darkened subterranean draft cutoff/level, Builders' Undercroft fifth hum resonance, stalactite water drip rate (`0.08–2.2 Hz`), drip brightness/pitch, early-reflection tail time, and distant rockfall cadence.
   - Enforced exact `0.0000` silence whenever `inCave <= 0`, `atmospherePressureAtm <= 0` (airless vacuum), or `onOneillWindow === true` (O'Neill Option B glass skylight bays).
   - Added `bigint`-safe seed handling via `normaliseSeed()`.
2. **`packages/audio/src/cave-drip/engine.ts`**:
   - Implemented zero-allocation `CaveDripEngine` (`process(outL, outR)`) with stereo pink-draft `TptSvf` bandpass resonators, optional Builders' Undercroft fifth hum (`68 Hz + 102 Hz` with WCAG `0.14 Hz` LFO, bypassed under `reducedMotion`), a fixed 6-voice rising-pitch stalactite water-drip chirp synth with stereo cross-ear early reflection, and a low-passed distant rockfall rumble voice (`triggerCaveDrip`, `triggerRockfallRumble`).
   - Exact `0.0000` idle/outdoor/Option-B/vacuum fast-path, `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio`, and `reducedMotion`.
3. **`packages/audio/src/cave-drip/worklet.ts` & `start.ts` & `public.ts`**:
   - Added `CaveDripProcessor` (`registerProcessor('arcward-cave-drip', CaveDripProcessor)`) with local AudioWorklet ambient declarations and closed-port/nullish guards.
   - Added `AudioDirector`-compatible `startCaveDrip(ctx, opts)` that evicts rejected `addModule` entries from its WeakMap cache, isolates `connect()`/`port.postMessage()` errors, resolves pending `stats()` promises on idempotent `stop()`, and never closes the caller-owned `AudioContext`.
4. **Package wiring & tests**:
   - Regenerated `packages/audio/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`.
   - Registered `cave-drip` (`28th` worklet) in `packages/audio/src/worklets.test.ts` and added `'cave-drip'` to `NON_ENGINE_DIRS` in `packages/audio/src/workbench.test.ts`.
   - Added `packages/audio/src/cave-drip/cave-drip.test.ts` covering all 5 cavern themes, O'Neill Option B & vacuum exact `0.0000` silence, stereo/mono rendering, drip/rumble impulse voices, Rule-9 CPU budget (`10x` CI cap), and `startCaveDrip` lifecycle/error teardown.

## Verification & measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/audio/src/`: **378 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/audio --project node`: **78/78 files, 433/433 PASS (`6.39 s`)** (`28/28` AudioWorklets verified)
- Rule-9 CPU (`src/cave-drip/cave-drip.test.ts`, `@arcward/perfkit measureBudget`):
  - **`raw = 0.0187 ms`, `normalised = 0.0066 ms` (`factor = 2.85`, real budget `< 0.05 ms`, `10×` CI cap `< 0.50 ms`)**
