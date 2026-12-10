# 2026-12-10 — M3 Climate: O'Neill Option B (`3L+3W`) Window-Bay Dryness & 24-Generator Biome Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-climate-optionb-profiles`
- **Scope:** `packages/worldgen/src/climate/{profiles.ts,profiles.test.ts,climate.ts,public.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-climate-optionb-profiles.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `packages/worldgen/src/generators/`, or `pnpm-lock.yaml`).

## Summary
Upgraded `@arcward/worldgen` climate generation (`packages/worldgen/src/climate/`) so closed O'Neill Option B (`3L+3W`) habitats and all **24** built-in pluggable world generators produce physically honest temperatures, rainfall, and wetness while keeping canonical `'ring-v1'` **100% bit-exact**:
- **New `packages/worldgen/src/climate/profiles.ts`:**
  - Exported `ONEILL_CLIMATE_WINDOW_MARGIN_FRAC = 0.015`, `ONEILL_CLIMATE_WINDOW_RAIN_DAMP = 0.25`, `oneillClimateBandPairCount(spec)` (normalizing even `6`, odd `3`, and defaulted `oneill-banded-v1` to `3` pairs; `0` on open rings and Option A), `isOneillOptionBClimateWindow(spec, sNorm, marginFrac)`, and multi-tile `isClimatePosInOneillWindow(spec, ts0, s, marginFrac)` using `ts0 * TILE_BASE_M + s` + `floorMod`.
  - Exported `GeneratorClimateProfile` and `resolveGeneratorClimateProfile(generatorId?)` covering all **24** live built-in generators (e.g. cold polar/proglacial `glacial-icecap-v1`/`glacial-lagoons-v1`, hyper-arid `desert-dunes-v1`/`salt-flats-v1`, humid tropical/montane `mangrove-deltas-v1`/`cloud-forest-v1`/`limestone-cenotes-v1`, windswept `obsidian-steppes-v1`, engineered temperate `oneill-banded-v1`/`oneill-habitat-v1`) with strictly neutral `'ring-v1'` and unknown-future fallback.
- **Updated `packages/worldgen/src/climate/climate.ts` & `public.ts`:**
  - Canonical open `'ring-v1'` takes the **100% unchanged** `tryBuildClimateGridWasm` + pure-TS path (`0`-bit diff on `golden/1-dev/climate.json` and `climate/wasm/wasm.test.ts`).
  - Pluggable generators and Option B cylinders build the climate elevation grid from `customGen.sampleCoarse(ctx, sNorm, uNorm).heightM`, clamp Option B recessed `-8 m` glass window strips above `ctx.waterLevelM` during moisture marching so glass bays never act as evaporating oceans, apply tailored `tempOffsetC`/`rainScale`/`rainFloorFactor`, and damp rainfall over structural glass strips (`* 0.25`) while preserving fast `trySampleClimateWasm` **0-ULP** TS/WASM sample parity.
- **Added `packages/worldgen/src/climate/profiles.test.ts`:** verifies Option B band normalization & multi-tile wrapping, Land Strip vs Glass Window dryness, all `>= 24` live generator profiles + biome temperature/rainfall ordering, exact TS vs WASM `climateInto` parity on `mangrove-deltas-v1`, `obsidian-steppes-v1`, and Option B, plus Rule-9 `@arcward/perfkit` `measureBudget`.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/worldgen/src/climate/`: **12 files, 0 issues**
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `@arcward/worldgen` Node Vitest (`src/climate/`): **4/4 files, 22/22 PASS**
  - `golden.test.ts`: **1/1 PASS** (100% bit-exact)
  - `climate.test.ts`: **13/13 PASS** (`climateInto = 96 ns/sample`)
  - `wasm/wasm.test.ts`: **4/4 PASS** (`great grid 7.32x`, `climateInto 3.82x`)
  - `profiles.test.ts`: **4/4 PASS** (`mangrove-deltas-v1` grid build `26.78 ms`, `sample(4096) = 0.587 ms`, `factor = 1.00`)
- Full `@arcward/worldgen` Node Vitest (`--project node`): **103/103 files passed (1 skipped), 563/563 PASS (`37.13 s`)** — 100% golden & WASM parity intact across every subsystem.
