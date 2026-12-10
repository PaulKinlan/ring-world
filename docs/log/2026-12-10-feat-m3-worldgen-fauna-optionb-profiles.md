# 2026-12-10 — M3 Fauna O'Neill Option B (`3L+3W`) Glass-Bay Exclusion & 24+ Generator Habitat Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-fauna-optionb-profiles`
- **Scope:** `packages/worldgen/src/fauna/{profiles.ts,profiles.test.ts,place.ts,index.ts,public.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-fauna-optionb-profiles.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `generators/`, `climate/`, `caves/`, `weather/`, `models/`, `ecology/`, or `pnpm-lock.yaml`).

## Summary
Upgraded `@arcward/worldgen` procedural fauna placement (`packages/worldgen/src/fauna/`) for closed O'Neill Option B (`3L+3W`) cylinders and all **24+** built-in pluggable world generators while preserving **100% bit-exact** canonical open `'ring-v1'` determinism, goldens, and WASM batch parity:
- **New `packages/worldgen/src/fauna/profiles.ts`:**
  - Exported `ONEILL_FAUNA_WINDOW_MARGIN_FRAC = 0.015`, `oneillFaunaBandPairCount(spec)` (normalizing even `6`, odd `3`, AND omitted/defaulted `bands` on `oneill-banded-v1` -> `3` pairs; `0` on Option A / open rings), `isOneillOptionBFaunaWindow`, `isFaunaPosInOneillWindow(spec, ts0, localS)`, and `isFaunaRingPosInOneillWindow(spec, pos)` (`absS(pos)` + `floorMod`).
  - Exported `GeneratorFaunaProfile`, `resolveGeneratorFaunaProfile`, and `resolveFaunaProfileForSpec` across all 24 live + 2 upcoming (`bioluminescent-fjords-v1`, `redwood-calderas-v1`) generators + neutral `'ring-v1'` and future-slug fallback.
- **Updated `packages/worldgen/src/fauna/place.ts`, `index.ts`, `public.ts`:**
  - Canonical open `'ring-v1'` runs 100% unchanged (**0-bit diff** on `fauna.test.ts`, `golden.test.ts`, and `wasm/wasm.test.ts`).
  - On Option B cylinders (`optBPairs > 0`), any candidate inside recessed glass bays or the `1.5%` structural mullion buffer is excluded from terrestrial/burrower/construct/marine placement (soaring aerial gliders remain allowed above interior glass bays).
  - Non-default generators apply tailored `landScale`/`seaScale`/`airScale`/`constructScale` pool weighting cleanly inside `placeFaunaCell`.

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/fauna/`: **16 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/fauna/`: **5/5 files, 18/18 PASS**
  - `src/fauna/profiles.test.ts`: **4/4 PASS** — `[worldgen-fauna-optionb] check(4096)=0.8448 ms (norm=0.5903 ms, factor=1.43)` (Rule-9 10x cap 5.0 ms)
  - `src/fauna/golden.test.ts`: **1/1 PASS** (canonical `'ring-v1'` bit-exact)
  - `src/fauna/wasm/wasm.test.ts`: **4/4 PASS** (`norm=0.0500 ms`)
  - `src/fauna/fauna.test.ts`: **7/7 PASS** (`placeFaunaCell=0.1291 ms norm`)
  - `src/fauna/generator-grounding.test.ts`: **2/2 PASS** (all 24 live generators grounded)
