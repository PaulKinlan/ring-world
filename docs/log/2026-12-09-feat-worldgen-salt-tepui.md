# 2026-12-09 — Pluggable `salt-flats-v1` & `cloud-forest-v1` World Generators (`16 -> 18` Built-In)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issue:** `Refs #2219`
- **Branch:** `antigravity/feat-worldgen-salt-tepui`

## What was built

Expanded Arcward's built-in pluggable world generator catalog in `@arcward/worldgen` by adding `salt-flats-v1` and `cloud-forest-v1` (bringing the built-in catalog on `main` to **18** generators), strictly inside `packages/worldgen/src/generators/**` (zero edits to existing generators, `packages/core`, `apps/`, or `pnpm-lock.yaml`):

1. **`salt-flats-v1` ("Salar Salt Flats")** (`packages/worldgen/src/generators/salt-flats-v1.ts`):
   - Salar de Uyuni vast mirror-flat crystalline mineral salt plains (`+0.35..+2.0 m`) and shallow reflective turquoise brine pans (`-1.5..0.0 m`) ideal for sky and ring-arch mirror reflections, encircled by smooth-shouldered highland cordillera ridges (`~2,200 m` open / `~1,150 m` cylinder even-integer wavelength) and occasional desert dome islands.
   - Pure deterministic `@arcward/detmath` + `@arcward/noise` (zero banned `Math.*`), strictly even `cordilleraCellPeriodS` & `brinePeriodS` guaranteeing exact `s = 0 / C` C0 continuity, module-scoped `Float64Array` column scratch for exact pointwise-vs-tile parity, and scale-aware `rim` / `caps` amplitudes.
2. **`cloud-forest-v1` ("Tepui Cloud Forest")** (`packages/worldgen/src/generators/cloud-forest-v1.ts`):
   - Mount Roraima towering flat-topped emerald tepui tablelands (`~2,000 m` open / `~1,100 m` cylinder smooth CDLOD bases so zero triangle needles) dropping into lush misty jungle valleys, winding emerald rivers, and waterfall plunge basins (pairs directly with `?flags=waterfalls`, `?flags=canopy-mist`, `?flags=valley-inversion`, and `?flags=river-rapids`).
   - Strictly even `tepuiCellPeriodS` & `riverPeriodS`, pure deterministic math, module-scoped column scratch, and scale-aware `rim` / `caps` amplitudes.
3. **Registry, Exports & Tests** (`packages/worldgen/src/generators/{registry,public,salt-tepui.test}.ts`):
   - Registers & exports `saltFlatsV1Generator` and `cloudForestV1Generator`; unit tests pin all registered generators + live dispatch, biome distributions, 24-slice open + 16-slice cylinder `s = 0 / C` C0 wrap continuity (`< 0.25 m`), tile seam & pointwise parity, CDLOD L3 (`< 2.0`) & L0 (`< 2.2`) slope guards, cylinder overview & capsule sweep, and Rule-9 L0 budgets.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `determinism`, `exports`, `layers`, `test-hygiene`)**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (41 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/`: **PASS (13/13 files, 49/49 tests, `4.28 s`)**
  - `salt-flats-v1` L0 tile: **`9.51 ms`** isolated (`2.58 ms` normalized in suite, `< 12 ms` target, `20 ms` real budget, `200 ms` CI cap)
  - `cloud-forest-v1` L0 tile: **`8.67 ms`** isolated (`9.71 ms` in suite, `< 12 ms` target, `20 ms` real budget, `200 ms` CI cap)
