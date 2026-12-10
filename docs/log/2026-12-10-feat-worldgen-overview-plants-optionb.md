# Log: M3 Overview Plant Canopy Overlay O'Neill Option B `3L+3W` Window & Mullion Exclusion

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-worldgen-overview-plants-optionb`

## Summary
Prevented `applyOverviewPlants` and `sampleOverviewPlantColorInto` (`packages/worldgen/src/overview/plants/**`) from tinting O'Neill Option B `3L+3W` transparent window strips, raised `+2.5 m` longitudinal steel mullions, and `+4 m` end-cap glass sills green with forest canopy on the overhead sky-arch overview texture:

- Added optional `optionBBandPairs` and `spec` fields to `OverviewPlantBlendOptions` / `ApplyOverviewPlantsOptions` + exported `resolveOverviewPlantOptionBBandPairs` (normalizing even `bands: 6` -> `3`, odd `bands: 3` -> `3`, omitted on `oneill-banded-v1` -> `3`, Option A `bands: 1` -> `0`, and open rings `ends !== 'caps'` -> `0`).
- `sampleOverviewPlantColorInto` returns `cover = 0` inside Option B window strips (`phase in [0.5, 1)`).
- `applyOverviewPlants` keeps the existing WAT/WASM path 100% untouched & bit-exact when `optionBBandPairs === 0` (canonical `'ring-v1'`, all open rings, and Option A), and skips canopy tinting across Option B window/mullion columns (`phase >= 0.5`) when `optionBBandPairs > 0`.
- Added unit tests in `packages/worldgen/src/overview/plants/plants.test.ts` verifying band normalization, scalar sampling, and full-band mullion/glass protection.

## Verification
- `./node_modules/.bin/biome check packages/worldgen/src/overview/plants/`: **0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run packages/worldgen/src/overview/plants/`: **2/2 files, ALL PASS**
