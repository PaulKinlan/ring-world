# 2026-12-10: Harden `@arcward/sim/{water,clock}` Option B pair cap, overflow-safe wrap & nullish guards

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-water-optionb-overflow-nullish-polish`
- **Scope (`8` files):**
  - `packages/sim/src/water/state.ts`
  - `packages/sim/src/water/system.ts`
  - `packages/sim/src/water/public.ts`
  - `packages/sim/src/water/water.test.ts`
  - `packages/sim/src/clock/clock.ts`
  - `packages/sim/src/clock/system.ts`
  - `packages/sim/src/clock/clock.test.ts`
  - `docs/log/2026-12-10-feat-sim-water-clock-optionb-overflow-nullish-polish.md`

## What changed

1. **Option B pair cap & generator normalization (`packages/sim/src/water/state.ts`, `public.ts`):**
   - Added and exported `MAX_SIM_WATER_OPTION_B_PAIRS = 12`, capping `resolveSimWaterOptionBBandPairs` so pathological `bands` inputs (e.g. `1e9`) cannot blow up `stripCount`.
   - Normalized `spec.generator` via `.trim().toLowerCase() === 'oneill-banded-v1'` when `bands` is omitted, `null`, or non-finite while preserving explicit Option A (`bands: 1 -> 0`) and open rings (`0`).
2. **Overflow-safe circumferential wrap & array/nullish guards (`packages/sim/src/water/state.ts`, `system.ts`, `public.ts`):**
   - Added and exported `wrapSimWaterAbsS(pos, circumferenceM)` using modular `TILE_BASE_M` fallback so extreme `ts0 = 1e308` / `s = 1e308` or non-tile-quantised cylinder circumferences never overflow to `NaN` inside `isSimWaterPosInOneillWindow`.
   - Rejected array `pos` and array `spec`/`atmosphere` in `wrapSimWaterAbsS`, `isSimWaterPosInOneillWindow`, and `isSimWaterVacuumRing`.
   - Guarded WeakMap/runtime helpers (`resetWaterIfPresent`, `syncWaterStateForRing`, `setWorldWater`, `activeWater`, `getWaterState`) and `waterSystem.tick` against nullish/array `world` or missing `world.view.pos`.
3. **Nullish clock/world guards (`packages/sim/src/clock/clock.ts`, `system.ts`):**
   - Guarded `setTimeScale`, `setTime`, `advanceClock`, and `clock` `system.tick` against nullish/non-object `clock` or `world` inputs.
4. **Regression tests (`water.test.ts`, `clock.test.ts`):**
   - Added unit coverage for trimmed mixed-case `' ONEILL-BANDED-V1 '`, `bands: 1e9`/`99` cap at `12`, `ts0 = 1e308` glass-bay detection, array/nullish `pos`/`spec`/`world` guards, and nullish `clock`/`world` guards.

## Verification

- `./node_modules/.bin/biome check packages/sim/src/water/{state,system,public,water.test}.ts packages/sim/src/clock/{clock,system,clock.test}.ts`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/water/ src/clock/`: **3/3 active files, 39/39 PASS** (including `water/wasm/wasm.test.ts` `6/6` bit-exact parity `6.77x`/`2.30x`)
