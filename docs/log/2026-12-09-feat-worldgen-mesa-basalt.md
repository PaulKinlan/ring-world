# 2026-12-09 — Pluggable `mesa-buttes-v1` & `basalt-columns-v1` World Generators (13 -> 15 Built-In)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issue:** `Refs #2219`
- **Branch:** `antigravity/feat-worldgen-mesa-basalt`

## What was built

Expanded Arcward's built-in pluggable world generator catalog in `@arcward/worldgen` from 13 to **15**, strictly inside `packages/worldgen/src/generators/**` (zero edits to existing generators, `packages/core`, `apps/`, or `pnpm-lock.yaml`):

1. **`mesa-buttes-v1` ("Mesa Buttes")** (`packages/worldgen/src/generators/mesa-buttes-v1.ts`):
   - Monument-Valley stratified red-rock mesas and broad flat-topped sandstone buttes (`~1,800 m` open / `~1,000 m` cylinder even-integer cell wavelength for rock-solid CDLOD shoulders), winding dry arroyos, and sunken emerald desert oasis basins.
   - Pure deterministic `@arcward/detmath` + `@arcward/noise` (zero banned `Math.*`), strictly even integer periodicities guaranteeing exact `s = 0 / C` C0 wrap continuity, module-scoped `Float64Array` column scratch for pointwise-vs-tile parity, and scale-aware open-ring (`rim`) / O'Neill cylinder (`caps`, `<= 10% R`) amplitudes.
2. **`basalt-columns-v1` ("Basalt Columns")** (`packages/worldgen/src/generators/basalt-columns-v1.ts`):
   - Giant's Causeway coastal basalt headlands, smooth 4-tier stepped columnar cliff shelves, dramatic offshore sea-stacks, and sheltered emerald coves (pairs directly with `?flags=coastal-surf` & `?flags=cliff-spray`).
   - Strictly even integer periodicities (`headlandPeriodS`, `stackCellPeriodS`), pure deterministic math, module-scoped column scratch, and scale-aware amplitudes.
3. **Registry, Exports & Tests** (`packages/worldgen/src/generators/{registry,public,mesa-basalt.test}.ts`):
   - Registers & exports `mesaButtesV1Generator` and `basaltColumnsV1Generator`, plus full unit tests covering live dispatch across all 15 built-in generators, biome distributions, 24-slice open + 16-slice cylinder `s = 0 / C` C0 continuity, pointwise-vs-tile parity, CDLOD L3 (`< 2.0`) & L0 (`< 2.2`) slope guards, cylinder overview & `groundFor` capsule sweep, and Rule-9 L0 budgets.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `determinism`, `exports`, `layers`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (32 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/`: **PASS (10/10 files, 35/35 tests)**
  - `mesa-buttes-v1` L0 tile: **`8.65 ms`** (`8.25 ms` isolated, real budget `20 ms`, CI cap `200 ms`)
  - `basalt-columns-v1` L0 tile: **`9.74 ms`** (`8.59 ms` isolated, real budget `20 ms`, CI cap `200 ms`)
