# Log: `worldgen-caves` (`#1268`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task Spec:** `docs/tasks/worldgen-caves.md` (Wave 16, M3, `?flags=natural-caves`)
- **Issue:** `#1268`

## Summary of Changes

Implemented the deterministic Layer 4 3D cave SDF, parent-owned entrance/starwell directory, and density carving helpers in `@arcward/worldgen`:

- [`packages/worldgen/src/caves/types.ts`](../packages/worldgen/src/caves/types.ts): `NATURAL_CAVES_FLAG = 'natural-caves'`, `CaveKind`, `CaveTheme`, `CaveEntranceKind`, `CaveEntrance`, `CaveSample`, `createCaveSample()`, province profile table covering `redwold`, `stillwater-pans`, `banded-reach`, `needle-sea`, `bloom-downs`, `blue-shelf`, `ember-breach`, `glow-fen`, `amber-erg`, and `machine-coast`, plus exact `normaliseCaveTS` and `wrapCellCoord` helpers dividing `CIRC_QUANTUM_M = 262,144 m` evenly.
- [`packages/worldgen/src/caves/entrances.ts`](../packages/worldgen/src/caves/entrances.ts): Bounded two-tier spatial cells (`512 m` sinkholes/cave mouths gated by province `sinkholeBias` and surface slope; `16,384 m` dry-land starwell shafts `12–24 m` radius reaching `floorH`), pure-arithmetic cylinder pre-rejection (`0` heap allocations on >99.8% of terrain columns), great-ring `ixHi` hash folding, and `caveEntrancesNear` seam-wrapped query.
- [`packages/worldgen/src/caves/sdf.ts`](../packages/worldgen/src/caves/sdf.ts): Allocation-free `caveSampleInto(...)` and `applyCavesToDensity(...)`:
  - **Foundation inviolability:** immediate zero return whenever `h <= foundationH + FOUNDATION_SHELL_MARGIN_M` (`0.5 m`), plus `6 m` smooth bottom taper for natural caves.
  - **Surface preservation:** outside `caveEntrancesNear` discs (`<= radiusM`), `carveM === 0` strictly above `surfaceH - 8 m` (guaranteeing `=== 0` for `h >= surfaceH - 4 m`).
  - **Underground variety:** winding tunnels from intersection of two orthogonal periodic `32 m` 3D noise isosurfaces (early skip on `|n1|`), deep caverns (`15–45 m` scale on `128 m` grid gated to `cover >= 40 m`), province themes + deep geothermal `ember-tube` transition, orthogonal `512 m` builders' undercroft corridors (`6 m` wide × `5 m` high on `floorH`), starwells, `skylightFactor`, and `flooded` (`h < ctx.waterLevelM`).
  - **Seamless great-ring wrap & precision:** hoisted periodic quintic `evalNoise3` folding per-plane high 32-bit cell epochs (`< 1e-6 m` across `s = 0` on `great`).
  - **Column coherence:** 1-slot exact column MRU cache avoiding repeated entrance/cell/province work across vertical `18^3` chunk columns.
- [`packages/worldgen/src/caves/index.ts`](../packages/worldgen/src/caves/index.ts) & [`packages/worldgen/src/index.ts`](../packages/worldgen/src/index.ts): Additive public API exports at top alphabetical slot before `./climate/climate.ts`.
- Tests & Goldens: `caves.test.ts`, `golden-cases.ts`, `golden.test.ts`, `golden.browser.test.ts`, and `packages/worldgen/golden/1-dev/caves.json`.

## Verification & Measurements

Run on `antigravity/feat-worldgen-caves`:

| Check | Result | Notes |
| --- | --- | --- |
| `biome check` (`10` files) | PASS | `0` errors, `0` warnings |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism (`0` banned `Math.*`), task files, wgsl, lockfile, decisions |
| `pnpm --filter @arcward/worldgen typecheck` | PASS | `tsc --noEmit` exit `0` |
| `vitest --project node src/caves/golden.test.ts` | PASS (`1/1`) | Matches `golden/1-dev/caves.json` across all 5 ring classes |
| `vitest src/caves/golden.browser.test.ts` | PASS (`1/1`) | Chromium isolated parity (`422 ms` test, `1.52 s` total) |
| `vitest --project node src/caves/caves.test.ts` | PASS (`7/7`) | `5,000` foundation points, surface margin, variety, great seam `< 1e-6 m`, NaN guards, budgets |
| `@arcward/perfkit` `caveSampleInto` (`2,048` samples) | PASS | **`0.878 us/sample`** (raw `0.878`, `runnerFactor = 1.00`, budget `< 1.5 us`, CI cap `15 us`) |
| `@arcward/perfkit` `18^3` chunk (`5,832` voxels) | PASS | **`1.461 ms`** isolated / **`1.495 ms`** full suite (`runnerFactor = 1.00`, budget `< 2.5 ms`, CI cap `25 ms`) |
| `vitest --project node` (`@arcward/worldgen`) | PASS | `34/35` files (`218/219` passed, `1` skipped `overview/picture.test.ts`) in `20.78 s` |
| `pnpm --filter @arcward/web build` | PASS | Production client bundle built in `681 ms` |
