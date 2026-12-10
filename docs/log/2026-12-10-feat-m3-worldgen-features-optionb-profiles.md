# 2026-12-10 — M3 Landmarks & POIs O'Neill Option B Exclusion, Pluggable Generator Grounding & Tailored Landform Profiles (`packages/worldgen/src/features/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-features-optionb-profiles`
- **Scope:** Strictly `packages/worldgen/src/features/{profiles.ts,profiles.test.ts,probe.ts,sector.ts,walking.ts,index.ts,public.ts}` + this log file (zero edits to `packages/core`, `packages/worldgen/src/generators/`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`; **100% bit-exact preservation for `'ring-v1'` golden & WASM parity tests**).

## What changed
1. **`packages/worldgen/src/features/profiles.ts` (new):**
   - **O'Neill Option B glass-strip & mullion seam-margin exclusion:** `FEATURE_ONEILL_SEAM_MARGIN_PHASE = 0.025`, `resolveFeatureOptionBBandPairs(spec)` (normalizes even `6` & odd `3` -> `3L+3W`, `ends === 'caps'` / `oneill-banded-v1`), zero-alloc `isFeaturePhaseInOptionBWindow` / `isFeatureInOneillOptionBWindow`, and O(1) span check `isFeatureSpanEntirelyInOptionBWindow`.
   - **Tailored non-`'ring-v1'` landform notability profiles:** `getGeneratorFeatureProfile(id)` (`null` identity bypass for `'ring-v1'`) and `listGeneratorFeatureProfiles()` covering `sea-stacks-v1`, `limestone-cenotes-v1`, `badlands-hoodoos-v1`, `glacial-lagoons-v1`, forward-compatible `mangrove-deltas-v1` & `obsidian-steppes-v1`, plus 8 extreme-biome generators (`cloud-forest-v1`, `salt-flats-v1`, `desert-dunes-v1`, `glacial-icecap-v1`, `coral-atoll-v1`, `braided-delta-v1`, `volcanic-caldera-v1`, `oneill-banded-v1`).
2. **`packages/worldgen/src/features/{probe.ts,sector.ts,walking.ts}`:**
   - **Pluggable generator terrain dispatch:** routes `baseHeightAtAbsTs`, `baseHeightAtAbs`, `evalStencilHeightsInto`, `evalVistaEye17`, `probeStandableAbs`, `snapToStandableNear`, `probeAdjacentWaterM`, `sectorFeatures` coarse lattice, and `walking.ts` through `resolveNonDefaultGenerator(ctx.spec)` (`customGen.heightAt` & `customGen.materialAt`) whenever a non-`'ring-v1'` generator is active (skipping `'ring-v1'` WASM & river-carve waterfalls so zero floating/buried landmarks or ghost waterfalls appear on pluggable worlds), while leaving `'ring-v1'` untouched bit-for-bit.
   - **Source-level Option B exclusion:** enforces glass+mullion exclusion across `probeStandableAbs`, `isBaseWalkableAbs`, `sectorFeatures`, and O(1) walking-cell skip in `walking.ts` for ANY generator combined with `ends: 'caps'` + `bands >= 2`.
   - **Tailored landform scoring:** applies non-`'ring-v1'` `kindBias` & `shoreMaxHeightM` inside `analyseStencil`, `scoreShoreFeature`, and `sectorFeatures` (identity bypass on `'ring-v1'`).
3. **`packages/worldgen/src/features/{index.ts,public.ts,profiles.test.ts}`:**
   - Exports new helpers/types cleanly via existing `packages/worldgen/src/index.ts` re-export.
   - Pins even `6`/odd `3` Option B glass+seam exclusion across `oneill-banded-v1`, `ring-v1` on Option B, and `limestone-cenotes-v1` on Option B; bit-exact terrain grounding & zero ghost waterfalls across `sea-stacks-v1`, `limestone-cenotes-v1`, `badlands-hoodoos-v1`, and `glacial-lagoons-v1`; forward-compatible `mangrove-deltas-v1` & `obsidian-steppes-v1` profiles; and Rule-9 budgets.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/features/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/features/`: **3/3 files, 25/25 PASS (`4.42 s`)**
  - `features.test.ts`: **15/15 PASS** (`200/200` within 250 m across all 5 ring classes; `featuresNear warm = 1.957 us`)
  - `wasm.test.ts`: **5/5 PASS** (0-ULP bit-exact `'ring-v1'` WASM parity)
  - `profiles.test.ts`: **5/5 PASS** (`optionB(4096) = 0.1846 ms`, `glassFeaturesNear = 0.0034 ms/call`, `factor = 1.00`)
