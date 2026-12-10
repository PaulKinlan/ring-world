# 2026-12-10 — 29th Procedural AudioWorklet `packages/audio/src/aurora-choir/` (`arcward-aurora-choir`)

- **Author:** `[antigravity gemini-4-neon]` (`m2-audio` swarm builder)
- **Branch:** `antigravity/feat-audio-aurora-choir`
- **Issue:** `Refs #178` (M3/M6 Polar Aurora & Ringworld Shadow-Square Eclipse Magnetospheric Choir)

## What changed

1. **`packages/audio/src/aurora-choir/types.ts`**:
   - Added `AURORA_CHOIR_PROCESSOR_NAME = 'arcward-aurora-choir'`, `AURORA_CHOIR_BUDGET_MS = 0.05`, and 4 magnetospheric acoustic modes (`'polar-curtain'`, `'eclipse-corona'`, `'fjord-phosphor'`, `'relay-harmonic'`).
   - Added pure `computeAuroraChoirTargets(sample)` computing 3-partial glass-ribbon choir ratios, altitude-lifted stereo magnetospheric whisper bandpass, spontaneous electrophonic glint cadence, and O'Neill Option B skylight bay skyward harmonic transmission (`windowTransmission = 1.15`).
   - Enforced exact `0.0000` silence in airless vacuum (`airDensity <= 0.005`), on wrecked derelict hulls (`wrecked === true`), or when both aurora and eclipse activity are idle (`<= 0.02`), with `bigint`-safe seed normalization.
2. **`packages/audio/src/aurora-choir/engine.ts`**:
   - Implemented zero-allocation `AuroraChoirEngine` (`process(outL, outR)`) combining stereo `TptSvf` bandpass magnetospheric whisper, 3-partial detuned harmonic glass-ribbon choir with WCAG `0.14 Hz` breathing LFO (bypassed cleanly under `reducedMotion`), and a fixed 6-voice zero-alloc SoA voice pool for crystalline electrophonic corona glints (`triggerCoronaGlint`) and resonant fifth-interval shadow-square eclipse chimes (`triggerEclipseChime`).
   - Exact `0.0000` idle/vacuum fast-path, `45 ms` de-zippering, `flushDenormal`, C1 soft-clip limiter, `monoAudio`, and `reducedMotion`.
3. **`packages/audio/src/aurora-choir/{worklet.ts,start.ts,public.ts}`**:
   - Added `AuroraChoirProcessor` (`registerProcessor('arcward-aurora-choir', AuroraChoirProcessor)`) with multi-channel mirroring (`out[c >= 2]`), local AudioWorklet ambient declarations, and closed-port/nullish guards.
   - Added `AudioDirector`-compatible `startAuroraChoir(ctx, destination, opts)` with WeakMap `addModule` rejection eviction, isolated connect/port error handling, pending `stats()` resolution on idempotent `stop()`, and caller-owned `AudioContext` preservation.
4. **Package wiring & tests**:
   - Regenerated `packages/audio/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`.
   - Registered `aurora-choir` (`29th` worklet) in `packages/audio/src/worklets.test.ts` and added `'aurora-choir'` to `NON_ENGINE_DIRS` in `packages/audio/src/workbench.test.ts`.
   - Added `packages/audio/src/aurora-choir/aurora-choir.test.ts` covering all 4 modes, O'Neill Option B skylight transmission, vacuum/wrecked/idle silence, stereo/mono/fast-path rendering, glint/chime impulse voices, Rule-9 CPU budget (`10x` CI cap), and `startAuroraChoir` lifecycle teardown.

## Verification & measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/audio/src/`: **384 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- FULL `@arcward/audio` Node Vitest (`--project node`): **79/79 files, 436/436 PASS (`29/29` AudioWorklets verified)**
- Rule-9 CPU (`src/aurora-choir/aurora-choir.test.ts`, `@arcward/perfkit measureBudget`):
  - **`raw = 0.0280 ms`, `normalised = 0.0280 ms` (`factor = 1.00`, real budget `< 0.05 ms`, `10×` CI cap `< 0.50 ms`)**
