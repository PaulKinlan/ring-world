# 2026-12-09 — Pluggable `karst-towers-v1` & `braided-delta-v1` World Generators (11 -> 13 Built-In)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issue:** `Refs #2219`
- **Branch:** `antigravity/feat-worldgen-karst-delta`

## What was built

Expanded Arcward's built-in pluggable world generator catalog in `@arcward/worldgen` from 11 to **13**, strictly inside `packages/worldgen/src/generators/**` (zero edits to `packages/core`, `glacial-icecap-v1.ts`, or `pnpm-lock.yaml`):

1. **`karst-towers-v1` ("Karst Towers")** (`packages/worldgen/src/generators/karst-towers-v1.ts`):
   - Guilin / Zhangjiajie-inspired limestone karst spire clusters with broad CDLOD-friendly bases (`~1,550 m` open-ring / `~950 m` cylinder cluster wavelength, sculpted flanks with pale limestone `rock` + rounded mossy `grass` crowns), winding emerald rivers (`-5.5..-13.5 m`), gravel sandbars, and sunken misty doline sinkholes (`-4..-9.5 m`).
   - Pure deterministic `@arcward/detmath` + `@arcward/noise` (zero banned `Math.*`), exact `s = 0 / C` wrap periodicity, module-scoped `Float64Array` column scratch for pointwise-vs-tile parity, and scale-aware amplitudes (`<= 10% R` on closed cylinders).
2. **`braided-delta-v1` ("Braided Delta")** (`packages/worldgen/src/generators/braided-delta-v1.ts`):
   - Sweeping alluvial braided river-delta islands (`+2..+18 m`), interlacing dual-phase distributary waterways & meandering oxbow lagoons (`-1.6..-6.0 m`, squarely in the shallow bathymetry / `?flags=water-caustics` sweet spot), broad golden sand shoals, and softly rising outer floodplain bluffs.
   - Pure deterministic `@arcward/detmath` + `@arcward/noise`, exact `s = 0 / C` periodicity, module-scoped column scratch, and scale-aware open-ring / O'Neill cylinder amplitudes.
3. **Registry, Exports & Tests** (`packages/worldgen/src/generators/{registry,public,karst-delta.test}.ts`):
   - Registers and exports `karstTowersV1Generator` and `braidedDeltaV1Generator`, plus full unit tests covering live dispatch, biome/bathymetry distributions, `s = 0 / C` wrap, pointwise-vs-tile parity, CDLOD `L3` slope smoothness (`< 2.2`), cylinder overview & `groundFor` capsule sweep, and Rule-9 L0 performance budgets.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `determinism`, `exports`, `layers`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (29 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/`: **PASS (9/9 files, 32/32 tests)**
  - `karst-towers-v1 L0 tile`: **`8.65 ms`** (real budget `20 ms`, CI cap `200 ms`)
  - `braided-delta-v1 L0 tile`: **`7.59 ms`** (real budget `20 ms`, CI cap `200 ms`)
