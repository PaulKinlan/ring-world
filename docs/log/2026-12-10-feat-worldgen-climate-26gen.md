# 2026-12-10 — M3 Climate Full 26-Generator Curated Parity (`bioluminescent-fjords-v1` & `redwood-calderas-v1`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-worldgen-climate-26gen`
- **Scope:** Strictly `packages/worldgen/src/climate/{profiles.ts,public.ts,profiles.test.ts}` and this session log (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`).

## What was done
- Added curated `GeneratorClimateProfile` entries for the newly live `#3540` generators **`bioluminescent-fjords-v1`** (`tempOffsetC: -4`, `rainScale: 1.46`, `rainFloorFactor: 0.22`) and **`redwood-calderas-v1`** (`tempOffsetC: 1`, `rainScale: 1.62`, `rainFloorFactor: 0.26`) in `packages/worldgen/src/climate/profiles.ts`, bringing `@arcward/worldgen` climate coverage to **26/26 (100%!)** curated profiles while keeping `'ring-v1'` strictly neutral (`tempOffsetC: 0`, `rainScale: 1`, `rainFloorFactor: 0`).
- Exported `hasCuratedClimateProfile(generatorId?)` from `packages/worldgen/src/climate/{profiles.ts,public.ts}`.
- Updated `packages/worldgen/src/climate/profiles.test.ts` to assert 100% curated coverage across every live generator in `listWorldGenerators()` (`>= 26`), physical temperature/rainfall ordering for `bioluminescent-fjords-v1` and `redwood-calderas-v1`, and exact TS-vs-WASM `climateInto` parity (`<= 1e-9`) on both new generators.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/climate/`: **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/climate/`: **PASS** (all goldens, WASM parity, Option B 3L+3W dryness, and 26-generator climate profiles green).
