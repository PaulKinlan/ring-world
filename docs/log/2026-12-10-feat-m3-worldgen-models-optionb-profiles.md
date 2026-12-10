# 2026-12-10 — M3/M4/M5 3D Model Sites: O'Neill Option B (`3L+3W`) Glass/Mullion Exclusion & 24+ Generator Settlement Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-models-optionb-profiles`
- **Scope:** `packages/worldgen/src/models/{option-b.ts,option-b.test.ts,sites.ts,public.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-models-optionb-profiles.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `generators/`, `climate/`, `caves/`, `weather/`, or `pnpm-lock.yaml`).

## Summary
Hardened 3D architectural model site placement (`packages/worldgen/src/models/`) for closed O'Neill Option B (`3L+3W`) cylinders and all **24+** built-in pluggable world generators while keeping canonical open `'ring-v1'` **100% bit-exact**:
- **New `packages/worldgen/src/models/option-b.ts`:**
  - Exported `ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC = 0.025` (clearing both recessed `-8 m` glazing and `2.5%` structural mullion beams), `oneillModelSiteBandPairCount(spec)` (even `6`, odd `3`, defaulted `oneill-banded-v1` -> `3` pairs; `0` on open rings/Option A), `isOneillOptionBModelWindow`, and multi-tile `isModelSitePosInOneillWindow(spec, ts0, s, marginFrac)` (`ts0 * TILE_BASE_M + s` + `floorMod`).
  - Exported `GeneratorModelSiteProfile`, `resolveGeneratorModelSiteProfile`, and `resolveModelSiteProfileForSpec` across all 24 live + 2 upcoming (`bioluminescent-fjords-v1`, `redwood-calderas-v1`) generators + neutral `'ring-v1'` and future-slug fallback.
- **Updated `packages/worldgen/src/models/sites.ts` & `public.ts`:**
  - Canonical open `'ring-v1'` runs 100% unchanged (`seeds.rule` & `standingHeight` untouched -> **0-bit diff** on `sites.test.ts` & `wasm/wasm.test.ts`).
  - Non-default generators & Option B cylinders feed profile-scaled `clusterChance` & `stationChance` directly into `seeds.rule` (preserving bit-exact `tileCandidatesViewWasm` vs TS parity!), reject any site inside Option B glass/mullion margins (`+ footprint half-width`), and reject `foundation` material so zero 3D stations/ruins/props ever perch on structural glass or mullion beams.
- **Added `packages/worldgen/src/models/option-b.test.ts`:** verifies Option B band normalization & multi-tile wrapping, zero sites on Option B glass/mullions across full cylinder scans (`even 6` & `odd 3`), `>= 24` live generator profiles, bit-exact TS vs WASM parity on `mangrove-deltas-v1`, `obsidian-steppes-v1`, and Option B, plus Rule-9 `@arcward/perfkit` `measureBudget`.

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/models/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/models/`: **3/3 files, 22/22 PASS**
  - `src/models/option-b.test.ts`: **4/4 PASS** — `[worldgen-models-optionb] check(4096)=0.6112 ms (norm=0.6024 ms, factor=1.36)` (well under 5.0 ms Rule-9 10x cap)
  - `src/models/wasm/wasm.test.ts`: **4/4 PASS** (`6.52x` batch, `3.25x` scalar, `1.27x` tile — 0-bit diff TS vs WASM)
  - `src/models/sites.test.ts`: **14/14 PASS** (canonical `'ring-v1'` bit-exact)
