# 2026-12-10 — M3 Hydrology Full 26-Generator Curated Profiles & Multi-Tile Option B Dry Glass-Bay Honesty

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-worldgen-water-26gen`
- **Scope:** Strictly `packages/worldgen/src/water/{profiles.ts,profiles.test.ts,index.ts,public.ts}` and this session log (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`).

## What was done
- Added `packages/worldgen/src/water/profiles.ts` providing curated `GeneratorHydrologyProfile` entries (`regime`, `freshwaterScale`, `cascadeScale`, `coastalExposure`, `summary`) across **100% (`26/26`)** of built-in pluggable world generators (including `#3540`'s `bioluminescent-fjords-v1` & `redwood-calderas-v1`, prototype-safe `Object.hasOwn` lookup, deterministic neutral `27+` fallback, and `resolveHydrologyProfileForSpec` inference for omitted-`generator` closed O'Neill cylinders) while preserving canonical `'ring-v1'` river networks and carving **100% bit-exact**.
- Added multi-tile O'Neill Option B (`3L+3W`) hydrology helpers (`resolveWaterOptionBBandPairs`, `isWaterPhaseInOptionBWindow`, `isWaterPosInOneillOptionBWindow`) normalizing even `6`, odd `3`, and omitted `bands` on `oneill-banded-v1` to `3` pairs, and re-exported all new additive symbols from `packages/worldgen/src/water/{index,public}.ts`.
- Added `packages/worldgen/src/water/profiles.test.ts` pinning `26/26` curated hydrology coverage, verifying zero phantom water over Option B `3L+3W` glass bays via `createWater(ctx).waterAt(...)` on `oneill-banded-v1`, `bioluminescent-fjords-v1`, and `redwood-calderas-v1`, confirming real wet water bodies on both newest generators, and benchmarking `isWaterPhaseInOptionBWindow` via `@arcward/perfkit`.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/water/`: **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/water/profiles.test.ts`: **PASS**
