# 2026-12-10 — M3 Ecology O'Neill Option B (`3L+3W`) Glass-Bay Grounding & 24+ Generator Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-ecology-optionb-profiles`
- **Scope:** `packages/worldgen/src/ecology/{profiles.ts,profiles.test.ts,grid.ts,migration.ts,index.ts,public.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-ecology-optionb-profiles.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `generators/`, `climate/`, `caves/`, `weather/`, `models/`, or `pnpm-lock.yaml`).

## Summary
Upgraded `@arcward/worldgen` living-ring ecology (`packages/worldgen/src/ecology/`) for closed O'Neill Option B (`3L+3W`) cylinders and all **24+** built-in pluggable world generators while preserving **100% bit-exact** canonical open `'ring-v1'` determinism and WASM stepping parity:
- **New `packages/worldgen/src/ecology/profiles.ts`:**
  - Exported `ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC = 0.015`, `oneillEcologyBandPairCount(spec)` (normalizing even `6`, odd `3`, AND omitted/defaulted `bands` on `oneill-banded-v1` -> `3` pairs; `0` on Option A / open rings), `isOneillOptionBWindowAtS`, and multi-tile `isEcologyPosInOneillWindow(spec, pos, marginFrac)` (`absS(pos)` + `floorMod`).
  - Exported `GeneratorEcologyProfile`, `resolveGeneratorEcologyProfile`, and `resolveEcologyProfileForSpec` across all 24 live + 2 upcoming (`bioluminescent-fjords-v1`, `redwood-calderas-v1`) generators + neutral `'ring-v1'` and future-slug fallback.
- **Updated `packages/worldgen/src/ecology/grid.ts`, `migration.ts`, `index.ts`, `public.ts`:**
  - Canonical open `'ring-v1'` bypasses scaling & Option B checks (**0-bit diff** on `ecology.test.ts`, `wasm.test.ts`, and `migration.test.ts`).
  - On Option B cylinders (`optBPairs > 0`), `createEcologyGrid` zeros `landMaskQ16` and non-`'air'` (`land`, `sea`, `wall`) `suitabilityQ16` inside recessed glass bays so structural glazing never hosts terrestrial, marine, or cliff-wall ecosystems; `evalFlowAtCell` & `listActiveMigrationCorridors` exclude all non-`'air'` migrations from glass bays; added multi-tile `sampleMigrationFlowAtPosInto(grid, pos, out, opts)`.
  - Non-default generators apply `productivityScale`, `seasonalityScale`, and `migrationScale` while preserving bit-exact `stepEcologyCols` WASM vs `stepEcologyColsTs` parity.

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/ecology/`: **16 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/ecology/`: **4/4 files, 27/27 PASS (`1.33 s`)**
  - `src/ecology/profiles.test.ts`: **4/4 PASS** — `[worldgen-ecology-optionb] check(4096)=0.4022 ms (norm=0.4022 ms, factor=1.00)` (Rule-9 10x cap 5.0 ms)
  - `src/ecology/migration.test.ts`: **5/5 PASS** (`sampleMigrationFlowInto = 0.0313 ms`)
  - `src/ecology/ecology.test.ts`: **13/13 PASS** (`full-ring step = 30.7 ms`)
  - `src/ecology/wasm.test.ts`: **5/5 PASS** (`wasm = 30.1 ms, speedup = 2.47x`, bit-exact parity)
