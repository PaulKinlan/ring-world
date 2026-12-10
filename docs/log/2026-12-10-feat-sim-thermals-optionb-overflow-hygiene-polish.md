# 2026-12-10: Harden `@arcward/sim/thermals` Option B pair cap, mixed-case generator & extreme `ts0`/`s` overflow wrap

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-thermals-optionb-overflow-hygiene-polish`
- **Scope (`5` files):**
  - `packages/sim/src/thermals/field.ts`
  - `packages/sim/src/thermals/system.ts`
  - `packages/sim/src/thermals/public.ts`
  - `packages/sim/src/thermals/thermals.test.ts`
  - `docs/log/2026-12-10-feat-sim-thermals-optionb-overflow-hygiene-polish.md`

## What changed

1. **Option B pair cap & generator normalization (`packages/sim/src/thermals/field.ts`, `public.ts`):**
   - Added and exported `MAX_THERMAL_OPTION_B_PAIRS = 12`, capping `resolveThermalOptionBBandPairs` so pathological `bands` values (e.g. `1e9`) cannot blow up `stripCount`.
   - Normalized `spec.generator` via `.trim().toLowerCase() === 'oneill-banded-v1'` when `bands` is omitted, `null`, or non-finite while preserving explicit Option A (`bands: 1 -> 0`) and open rings (`0`).
2. **Overflow-safe circumferential wrapping (`packages/sim/src/thermals/field.ts`, `system.ts`, `public.ts`):**
   - Added and exported `wrapThermalAbsS(pos, circumferenceM)` and `wrapThermalDeltaS(from, to, circumferenceM)`, keeping exact `deltaPosS` / `floorMod` fast paths on canonical positions while falling back to modular `TILE_BASE_M` arithmetic on extreme `ts0`/`s` (e.g. `1e308`) or non-tile-quantised cylinder circumferences instead of silently collapsing to `0` or `NaN`.
   - Routed `wrapTileAbsS`, `isThermalPosInOneillWindow`, `resolveThermalOptionBLandNudgeDir`, column distance evaluation in `evaluateThermalField`, `posChangedExternally`, and `maybeRefreshColumns` through `wrapThermalAbsS` / `wrapThermalDeltaS`.
   - Rejected array `pos` cleanly across all thermal Option B and wrap helpers.
3. **Regression tests (`packages/sim/src/thermals/thermals.test.ts`):**
   - Added unit coverage for trimmed mixed-case `' ONEILL-BANDED-V1 '`, `bands: 1e9`/`99` capping at `12`, `ts0 = 1e308` wrap/delta/glass-bay detection/Land Strip nudge direction, and array/nullish `pos` guards.

## Verification

- `./node_modules/.bin/biome check packages/sim/src/thermals/{field,system,public,thermals.test}.ts`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/thermals/`: **3/3 files, 27/27 PASS (`1.54 s`)**
  - `wasm/wasm.test.ts` `4/4` bit-exact parity (`scanRim24km 2.20 us 2.32x`, `113-col field 2.97 us 2.02x`, steady-state `3.20 us/tick` vs `50 us` budget)
