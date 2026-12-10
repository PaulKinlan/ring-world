# 2026-12-10 — M3-D Caves & Undercroft Full 26-Generator Curated Parity (`bioluminescent-fjords-v1` & `redwood-calderas-v1`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-worldgen-caves-26gen`
- **Scope:** Strictly `packages/worldgen/src/caves/{profiles.ts,index.ts,public.ts,caves-v2.test.ts}` and this session log (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`).

## What was done
- Added curated `GeneratorCaveProfile` entries for `#3540`'s **`bioluminescent-fjords-v1`** (`themeOverride: 'sea-cave'`, `sinkholeScale: 1.32`, `cavernScale: 1.18`) and **`redwood-calderas-v1`** (`themeOverride: 'root-hall'`, `sinkholeScale: 1.42`, `cavernScale: 1.20`) in `packages/worldgen/src/caves/profiles.ts`, bringing `@arcward/worldgen` natural caves & Builders' Undercroft coverage to **26/26 (100%!)** curated profiles while keeping canonical `'ring-v1'` strictly neutral (`1.0` multipliers, `themeOverride: null`).
- Exported `hasCuratedCaveProfile(generatorId?)` from `packages/worldgen/src/caves/{profiles.ts,index.ts,public.ts}`.
- Updated `packages/worldgen/src/caves/caves-v2.test.ts` to assert 100% curated coverage across every live generator in `listWorldGenerators()` (`>= 26`) and verify exact TS-vs-WASM `caveSampleInto` / `caveSampleIntoWithWasm` parity across both `bioluminescent-fjords-v1` (`sea-cave`) and `redwood-calderas-v1` (`root-hall`).

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/caves/`: **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/caves/`: **PASS** (all goldens, WASM parity, Option B 3L+3W glass-strip exclusion, and 26-generator cave profiles green).
