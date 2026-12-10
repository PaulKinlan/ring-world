# 2026-12-10 — PR #96: 33rd Procedural AudioWorklet `coral-lagoon` (`arcward-coral-lagoon`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Author the 33rd procedural AudioWorklet (`packages/audio/src/coral-lagoon/`, `arcward-coral-lagoon`) synthesizing coral atoll, kelp cove, tide pool, and bioluminescent shoal acoustic beds with snapping-shrimp cavitation crackles, shallow surf wash, warm lagoon swell, and rising-pitch Minnaert reef bubble pops.

## What Changed

1. **`packages/audio/src/coral-lagoon/types.ts`**
   - Exported `CORAL_LAGOON_PROCESSOR_NAME = 'arcward-coral-lagoon'`, `CORAL_LAGOON_VACUUM_DENSITY = 0.005`, `CORAL_LAGOON_MIN_PRESENCE = 0.02`, `CORAL_LAGOON_MAX_VOICES = 6`, `CORAL_LAGOON_BUDGET_MS = 0.05`.
   - Defined 4 reef acoustic modes (`'atoll-reef' | 'kelp-cove' | 'tide-pool' | 'biolum-shoal'`), `CORAL_LAGOON_MODE_PROFILES`, `normalizeCoralLagoonSeed` (`number | bigint | string`), `emptyCoralLagoonSample`, `mergeCoralLagoonSample`, and `computeCoralLagoonTargets`.
   - Enforces exact `0.0000` silence in vacuum (`airDensity <= 0.005`), on `'wrecked'` hulks, over O'Neill Option B transparent glass skylight bays (`inOptionBWindow === true`), or when `lagoonPresence < 0.02` / `gain <= 1e-4`.
   - Supports `reducedMotion` (disables wave LFO and halves snapping-shrimp / bubble rates) and `monoAudio`.
2. **`packages/audio/src/coral-lagoon/engine.ts`**
   - Zero-allocation `CoralLagoonEngine` with stereo `TptSvf` shallow surf wash & lagoon sub-swell filters, deterministic `XorShift32` PRNG, fixed 6-voice SoA transient pool (`triggerShrimpSnap` downward cavitation crackle & `triggerReefBubble` upward `1.38x` Minnaert bubble chirp), denormal flushing, soft-clip ceiling, and bit-exact `monoAudio` fold-down.
3. **`packages/audio/src/coral-lagoon/worklet.ts`** & **`start.ts`** & **`public.ts`**
   - `CoralLagoonProcessor` registered as `'arcward-coral-lagoon'` with malformed `processorOptions` / `outputs` / `ev?.data` guards.
   - `startCoralLagoon(ctx, destination, options)` main-thread lifecycle host with WeakMap module cache, nullish `options` guard, isolated `obs.error` reporting, and idempotent `stop()` that never closes caller-owned `AudioContext`.
4. **`packages/audio/src/coral-lagoon/coral-lagoon.test.ts`**
   - 4 comprehensive tests covering mode/seed/target mapping & non-finite safety, exact `0.0000` vacuum/wrecked/Option B/absent silence, deterministic stereo DSP + mono fold-down + reset + `measureBudget` performance check, and `CoralLagoonProcessor` + `startCoralLagoon` lifecycle.
5. **`packages/audio/src/index.ts`** (regenerated via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`) & **`packages/audio/src/workbench.test.ts`** (added `'coral-lagoon'` to `NON_ENGINE_DIRS`).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/audio/src/coral-lagoon/ packages/audio/src/index.ts packages/audio/src/workbench.test.ts`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/coral-lagoon/coral-lagoon.test.ts`, `src/workbench.test.ts`): **2/2 files, 9/9 PASS (`328 ms`)**
- **DSP Budget (`measureBudget`, 5 rounds × 200 blocks, 2 warmups):** **`0.01560 ms` normalised / 128-frame block** (`3.2×` faster than the `0.05 ms` real budget).
