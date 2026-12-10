# 2026-12-10 — M3 Notable Features Full 26-Generator Profiles & Multi-Tile Option B Helper

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-worldgen-features-26gen`
- **Scope:** Strictly `packages/worldgen/src/features/{profiles.ts,index.ts,public.ts,sector.ts,probe.ts,profiles.test.ts}` and this session log (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`).

## What was done
- Expanded `GENERATOR_FEATURE_PROFILES` in `packages/worldgen/src/features/profiles.ts` from `14 -> 25` non-`'ring-v1'` built-in pluggable world generators (**`26/26` full coverage** across every live registered generator, adding `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `alpine-fjord-v1`, `archipelago-v1`, `basalt-columns-v1`, `canyon-rift-v1`, `fist-of-god-v1`, `karst-towers-v1`, `mesa-buttes-v1`, `oneill-habitat-v1`, and `terraced-garden-v1`), while preserving `null` identity bypass for canonical open `'ring-v1'` so golden hashes and WASM parity stay **100% bit-exact**.
- Added multi-tile `isFeaturePosInOneillOptionBWindow(spec, pos, seamMarginPhase?)` (`ts0 * TILE_BASE_M + s` + `floorMod`) and `resolveFeatureProfileForSpec(spec)` (inferring `'oneill-banded-v1'` / `'oneill-habitat-v1'` on closed cylinders with omitted `generator`, while returning `null` for canonical open `'ring-v1'`), wired into `sector.ts` & `probe.ts` and re-exported from `features/{index,public}.ts`.
- Expanded `packages/worldgen/src/features/profiles.test.ts` to assert tailored profiles across **all 25 non-`'ring-v1'` live generators** (`listWorldGenerators().length >= 26`), verify `isFeaturePosInOneillOptionBWindow` & `resolveFeatureProfileForSpec`, and confirm bit-exact `sectorFeatures` & `featuresNear` grounding across `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, `sea-stacks-v1`, `limestone-cenotes-v1`, `badlands-hoodoos-v1`, and `glacial-lagoons-v1`.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/features/`: **18 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/features/`: **4/4 files, 28/28 PASS** (`features.test.ts` 15/15 `200/200` density, `profiles.test.ts` 5/5 `optionB(4096)=0.1855ms`, `glassFeaturesNear=0.0037ms/call`, `wasm.test.ts` 5/5, `probe-waterfall.test.ts` 3/3)
