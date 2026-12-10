# 2026-12-10: Harden `@arcward/sim/craft` Option B normalization, extreme `ts0` overflow wrap & nullish guards

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-craft-optionb-overflow-nullish-polish`
- **Scope (`5` files):**
  - `packages/sim/src/craft/envelope.ts`
  - `packages/sim/src/craft/system.ts`
  - `packages/sim/src/craft/public.ts`
  - `packages/sim/src/craft/envelope.test.ts`
  - `docs/log/2026-12-10-feat-sim-craft-optionb-overflow-nullish-polish.md`

## What changed

1. **Overflow-safe circumferential wrapping (`packages/sim/src/craft/envelope.ts`, `public.ts`):**
   - Added and exported `wrapCraftAbsS(pos, circumferenceM)` and `wrapCraftDeltaS(from, to, circumferenceM)`, keeping exact `deltaPosS` / `floorMod` fast paths on canonical coordinates while falling back to modular `TILE_BASE_M` arithmetic when `pos.ts0 * TILE_BASE_M` overflows `float64` (e.g. `ts0 = 1e308`) or on non-tile-quantised cylinder circumferences.
   - Replaced all three overflowing `pos.ts0 * TILE_BASE_M + pos.s` computations in `isCraftPosOverOptionBWindow`, `evaluateCraftLandingZone`, and `evaluateCraftCruiseSafetyInto` with `wrapCraftAbsS(pos, C)`.
2. **Canonical Option B generator & band normalization (`packages/sim/src/craft/envelope.ts`):**
   - Updated `resolveCraftOptionBBandPairs` to match trimmed lowercase `generator === 'oneill-banded-v1'` and default `bands: undefined | null | NaN` to `3` pairs (`3L+3W`) while preserving explicit Option A (`bands: 1 -> 0`) and open rings (`0`).
3. **Nullish target & margin guards (`packages/sim/src/craft/envelope.ts`):**
   - Guarded `isCraftPosOverOptionBWindow` against nullish/array `pos` and non-finite/out-of-range `margin` (`[0, 0.25]`).
   - Guarded `evaluateCraftFlightEnvelopeInto` and `evaluateCraftCruiseSafetyInto` against nullish `out` / `pos`.
   - Guarded `evaluateCraftLandingZone` against nullish/non-finite `pos` so `safeTarget` is always populated with finite coordinates.
4. **Overflow-safe teleport detection (`packages/sim/src/craft/system.ts`):**
   - Switched `posChangedExternally` from raw `deltaPosS` to `wrapCraftDeltaS(viewPrev, lastEye, circumferenceM)` so extreme `ts0` teleports cannot silently evaluate `Math.abs(NaN) > 1e-6 === false`.
5. **Regression tests (`packages/sim/src/craft/envelope.test.ts`):**
   - Added unit coverage for trimmed mixed-case `' ONEILL-BANDED-V1 '` with `bands: NaN` / `null` / `1`, `ts0 = 1e308` wrap/delta/glass-bay detection/landing advice/cruise safety avoidance, and nullish `pos`/`out`/`margin` guards.

## Verification

- `./node_modules/.bin/biome check packages/sim/src/craft/{envelope,system,public,envelope.test}.ts`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/craft/`: **9/9 files, 69/69 PASS (`2.81 s`)**
  - `evaluateCraftFlightEnvelopeInto = 0.213 us/call`, `evaluateCraftCruiseSafetyInto = 0.383 us/call` (vs `50 us` budget)
  - All WASM parity suites (`wasm.test.ts` `5/5`, `live.test.ts` `3/3`, `chord/wasm/wasm.test.ts` `4/4`) PASS
