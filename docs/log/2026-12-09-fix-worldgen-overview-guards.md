# 2026-12-09 — `fix-worldgen-overview-guards`

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `contracts`)
- **Branch:** `antigravity/fix-worldgen-overview-guards`

## What changed

Cohesive, 100%-disjoint bundle strictly inside `packages/worldgen/src/overview/{overview.ts,inland-water.ts,plants/palette.ts,plants/apply.ts,overview.test.ts,inland-water.test.ts,plants/plants.test.ts}` (zero `wasm/` edits):

1. **`packages/worldgen/src/overview/overview.ts`:**
   - Guarded nullish `spec`/`ctx` and malformed `rows` tuples with structured `RangeError`s in `overviewSize()` and `generateOverviewImpl()`.

2. **`packages/worldgen/src/overview/inland-water.ts`:**
   - Added positive-finite `circumferenceM`/`widthM` validation to `overviewProvinceAt()` (matching `overviewProvinceCount()` and `overviewStartColumn()`).
   - Replaced `floorMod(sM / circumferenceM, 1) * periodS` with overflow-safe `startColumnForSM()` (`floorMod(sM, C) / C` clamped into `[0, periodS - 1]`) in `overviewStartColumn()` and `overviewProvinceOrder()`.
   - Added `assertValidInlandWater()` validating `w.coverM2`, `w.levelM`, `w.stamped`, and `w.added` upfront before mutating `w.added`, guarded nullish `ctx`/`spec`/`net`/`net.lakes`, and checked `Number.isSafeInteger(expectedBytes)` on packed network headers.
   - Fixed `applyInlandWater()` when `need = 0.5 * texelS * texelU` is `NaN` or `<= 0` (previously `coverM2[t] < NaN === false` stamped every dry texel as water!), validated `w`/`band`/`dirtyRows` types and lengths, and guarded `Number.isFinite(level)` before lowering band heights.

3. **`packages/worldgen/src/overview/plants/palette.ts`:**
   - Guarded nullish `tree`/`biosphere`/`species`/`grid`/`foodWeb` and missing/short `leafColours`/`barkColour`/`baseColour` arrays.

4. **`packages/worldgen/src/overview/plants/apply.ts`:**
   - Guarded nullish `base`/`target`/`grid`/`palette`/`out`/`densityScratch` and `speciesCount > 0xffff` (`Uint16Array` slot truncation).
   - Fixed `applyOverviewPlantsCore()` parity bug when `effectiveBiomass` overflows to `Infinity` (`Infinity / Infinity = NaN` previously dropped canopy tint instead of clamping to `maxBlend`, unlike `sampleOverviewPlantColorUnchecked()`), and guarded non-finite `totalWeight` / `srRaw`/`sgRaw`/`sbRaw`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check src/overview/{overview.ts,inland-water.ts,overview.test.ts,inland-water.test.ts,plants/palette.ts,plants/apply.ts,plants/plants.test.ts}`: **PASS** (`7` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/`: **PASS** (**7/7 active files, 36/36 tests**, `2.70 s`; `golden.test.ts` bit-exact; `plants 16384x32 = 8.55 ms` vs `40 ms` budget; WASM parity bit-exact across `overview`, `inland-water`, and `overview-plants`)
