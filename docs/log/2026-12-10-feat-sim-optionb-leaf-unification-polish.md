# 2026-12-10: Unify all 11 remaining `@arcward/sim` Option B leaf modules (generator normalization, non-quantised & extreme `ts0`/`s` wrap, array/nullish guards)

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-optionb-leaf-unification-polish`
- **Scope (`13` files):**
  - `packages/sim/src/transit/option-b.ts`
  - `packages/sim/src/transit/option-b.test.ts` (`A`)
  - `packages/sim/src/survival/exposure.ts`
  - `packages/sim/src/ecology/option-b.ts`
  - `packages/sim/src/fauna/option-b.ts`
  - `packages/sim/src/weather-terminator/option-b.ts`
  - `packages/sim/src/cairns/option-b.ts`
  - `packages/sim/src/echo-stones/option-b.ts`
  - `packages/sim/src/gear/option-b.ts`
  - `packages/sim/src/markings/option-b.ts`
  - `packages/sim/src/soaring/option-b.ts`
  - `packages/sim/src/survey/option-b.ts`
  - `docs/log/2026-12-10-feat-sim-optionb-leaf-unification-polish.md` (`A`)

## What changed

1. **Canonical trimmed lowercase `'oneill-banded-v1'` normalization across all 11 Option B leaves:**
   - Updated `resolve*OptionBBandPairs` in `transit`, `survival`, `ecology`, `fauna`, `weather-terminator`, `cairns`, `echo-stones`, `gear`, `markings`, `soaring`, and `survey` to normalize `ring.generator.trim().toLowerCase() === 'oneill-banded-v1'` (preserving explicit Option A `bands < 2 -> 0`, open rings `-> 0`, and the `<= 12` pair cap).
2. **Exact sub-metre precision on tile-quantised rings + exact modular wrap on non-quantised cylinders & extreme `ts0`/`s = 1e308`:**
   - Upgraded `safeWrappedAbsS` / `wrap*AbsS` / `is*PosInOptionBWindow` across all 11 leaves so integer-tile rings (`Number.isInteger(C / TILE_BASE_M)`) pre-reduce `ts0` modulo `tilesPerRing` (preserving full sub-metre precision even at `ts0 = 3.2e13`) and pre-reduce `s` modulo `C` (fixing `s = 1e308` overflow to `NaN`), while non-tile-quantised cylinder circumferences (e.g. `20_500 m`) use exact modular `floorMod(floorMod(ts0, C) * TILE_BASE_M, C) + floorMod(s, C)` with zero fractional-tile drift.
3. **Array, nullish & margin guards:**
   - Rejected array `pos` and array `ring` cleanly across all 11 leaves.
   - Clamped non-finite/out-of-range `margin` (`[0, 0.24]`) in `isTransitPosOnOptionBWindow`.
   - Guarded nullish/array `pos` and nullish `out` across `snapTransitStopToLandStripInto`, `wrapCairnPosInto`, `wrapEchoStonePosInto`, `normaliseGearPosSafe`, `wrapMarkingPosInto`, `wrapSoaringPosInto`, and `wrapSurveyPosInto`.
4. **Unified regression test (`packages/sim/src/transit/option-b.test.ts`):**
   - Verifies all 11 Option B leaves on trimmed mixed-case `' ONEILL-BANDED-V1 '`, `bands: NaN`/`1`/`1e9`, extreme `ts0 = 1e308` and `s = 1e308` on a non-tile-quantised cylinder (`20_500 m`), and array/nullish target/`out`/`margin` guards.

## Verification

- `./node_modules/.bin/biome check` (`12` files): **0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/transit/ src/survival/ src/ecology/ src/fauna/ src/weather-terminator/ src/cairns/ src/echo-stones/ src/gear/ src/markings/ src/soaring/ src/survey/`: **22/22 files, 144/144 PASS (`3.63 s`, all 7 WASM parity suites PASS)**
