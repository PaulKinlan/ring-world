# 2026-12-10 — M3 Flora/Forest Option B Glass-Strip Hardening & Tailored Generator Canopy Profiles (`packages/worldgen/src/life/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-life-optionb-profiles`
- **Scope:** Strictly `packages/worldgen/src/life/placement/{profiles.ts,profiles.test.ts,density.ts,place.ts,public.ts}` + this log file (zero edits to `packages/core`, `packages/worldgen/src/generators/`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`; **100% bit-exact preservation for `'ring-v1'` golden tests**).

## What changed
1. **`packages/worldgen/src/life/placement/profiles.ts` (new):**
   - **O'Neill Option B glass-strip + mullion seam exclusion:** `PLANT_ONEILL_SEAM_MARGIN_PHASE = 0.025`, `resolvePlantOptionBBandPairs(spec)` (normalizes even `6` & odd `3` -> `3L+3W` pairs, `ends === 'caps'` / `oneill-banded-v1`), zero-alloc `isOptionBPhaseInWindow` / `isPlantInOneillOptionBWindow`, and O(1) tile-level `isPlantTileEntirelyInOptionBWindow`.
   - **Tailored non-`'ring-v1'` canopy & biome-flora profiles:** `getGeneratorCanopyProfile(id)` (`null` identity bypass for `'ring-v1'`) and `listGeneratorCanopyProfiles()` covering `badlands-hoodoos-v1`, `glacial-lagoons-v1`, `sea-stacks-v1`, `limestone-cenotes-v1`, forward-compatible `mangrove-deltas-v1` & `obsidian-steppes-v1`, plus `cloud-forest-v1`, `salt-flats-v1`, `desert-dunes-v1`, `glacial-icecap-v1`, `coral-atoll-v1`, `braided-delta-v1`, `volcanic-caldera-v1`, and `oneill-banded-v1` (canopy scale, moisture bias, per-material suitability, altitude/slope/shoreline tapers, and per-species density weights).
2. **`packages/worldgen/src/life/placement/density.ts` & `place.ts`:**
   - Enforces Option B glass-strip + mullion seam exclusion at the source across `plantCover`, `speciesDensity`, `evalCellTerrainProb`, and `placePlants` (with O(1) tile skip for pure glass-strip tiles) — protecting ANY generator combined with `ends: 'caps'` + `bands >= 2`.
   - Applies non-`'ring-v1'` `GeneratorCanopyProfile` uniformly across `getPlantContext` (`provinceCoverFactor`, `maxMatCover`, `densityPerM2`, `maxCellProb`), `plantCover`, `speciesDensity`, and `evalCustomGeneratorTerrainProb` so Pass 1 upper bounds and Pass 2 probabilities remain 100% mathematically consistent while `'ring-v1'` executes its exact untouched bit-identical path.
3. **`packages/worldgen/src/life/placement/public.ts` & `profiles.test.ts` (new):**
   - Exports `PLANT_ONEILL_SEAM_MARGIN_PHASE`, `resolvePlantOptionBBandPairs`, `isPlantInOneillOptionBWindow`, `getGeneratorCanopyProfile`, `listGeneratorCanopyProfiles`, and `type GeneratorCanopyProfile`.
   - Pins even `6`/odd `3` Option B glass+seam exclusion across `oneill-banded-v1`, `ring-v1` on Option B, and `limestone-cenotes-v1` on Option B; botanical cover polarity & bit-exact grounding across `badlands-hoodoos-v1`, `glacial-lagoons-v1`, `sea-stacks-v1`, and `limestone-cenotes-v1`; `placePlants` vs integrated `speciesDensity` statistical agreement; forward-compatible `mangrove-deltas-v1` & `obsidian-steppes-v1` profiles; and Rule-9 budgets.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/life/placement/`: **19 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/life/`: **12/12 files, 72/72 PASS (`2.90 s`)**
  - `golden.test.ts`: **100% bit-exact PASS**
  - `wasm.test.ts` & `placement-wasm.test.ts`: **0-ULP byte-identical PASS**
  - `generator-grounding.test.ts`: **2/2 PASS (all built-in generators grounded bit-exact)**
  - `profiles.test.ts`: **7/7 PASS** (`optionB(4096) = 0.1927 ms`, `glassTileSkip = 0.00047 ms/tile`, `factor = 1.00`)
