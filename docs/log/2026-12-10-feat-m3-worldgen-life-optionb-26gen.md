# 2026-12-10 — M3 Flora & Canopy Placement: Full 26-Generator Profiles & Multi-Tile Option B (`3L+3W`) Exclusion

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-life-optionb-26gen`
- **Scope:** `packages/worldgen/src/life/placement/{profiles.ts,profiles.test.ts,density.ts,public.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-life-optionb-26gen.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `generators/`, `climate/`, `caves/`, `weather/`, `models/`, `ecology/`, `fauna/`, or `pnpm-lock.yaml`).

## Summary
Completed full **26-generator** (`24` live + upcoming `bioluminescent-fjords-v1` & `redwood-calderas-v1`) botanical canopy profiles and multi-tile `absS(pos)` O'Neill Option B (`3L+3W`) exclusion helpers in `packages/worldgen/src/life/placement/` while keeping canonical open `'ring-v1'` **100% bit-exact**:
- **Updated `packages/worldgen/src/life/placement/profiles.ts` & `public.ts`:**
  - Added multi-tile `isPlantPosInOneillOptionBWindow(spec, pos, seamMarginPhase)` (`absS(pos)` + `floorMod`) supporting even (`6`), odd (`3`), and defaulted `oneill-banded-v1` (omitted `bands`) Option B cylinders.
  - Added `resolveGeneratorCanopyProfileForSpec(spec)` inferring `'oneill-banded-v1'` vs `'oneill-habitat-v1'` on closed cylinders with omitted `generator`, while returning `null` for canonical open `'ring-v1'` (0-bit diff on all goldens) and unknown future `27+` generators.
  - Added 11 tailored botanical canopy profiles (`oneill-habitat-v1`, `archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`, `terraced-garden-v1`, `fist-of-god-v1`, `karst-towers-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, plus proactive `'bioluminescent-fjords-v1'` & `'redwood-calderas-v1'`) -> **25/25** non-`'ring-v1'` generators covered (`26/26` total).
- **Updated `packages/worldgen/src/life/placement/density.ts` & `profiles.test.ts`:**
  - Wired `resolveGeneratorCanopyProfileForSpec(ctx.spec)` in `density.ts` (strictly `null` on canonical open `'ring-v1'`).
  - Expanded `profiles.test.ts` to verify all `>= 23` live non-`'ring-v1'` generators + `bioluminescent-fjords-v1` & `redwood-calderas-v1`, multi-tile `absS(pos)` wrap parity, and live grounded placement across `mangrove-deltas-v1` & `obsidian-steppes-v1`.

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/life/placement/`: **19 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/life/placement/`: **6/6 files, 32/32 PASS (`4.41 s`)**
  - `src/life/placement/golden.test.ts`: **1/1 PASS** (15/15 canonical `'ring-v1'` goldens bit-exact)
  - `src/life/placement/wasm/placement-wasm.test.ts`: **5/5 PASS** (byte-identical WASM vs TS)
  - `src/life/placement/profiles.test.ts`: **7/7 PASS** — `[worldgen-life-profiles] optionB(4096)=0.2386ms (factor=1.00), glassTileSkip=0.00032ms/tile` (also caught & fixed two pre-existing test-isolation gaps by importing `generators/registry.ts` and passing true defensive odd `bands: 3` + omitted `bands`)
  - `src/life/placement/density.test.ts`: **7/7 PASS**
  - `src/life/placement/generator-grounding.test.ts`: **2/2 PASS**
  - `src/life/placement/place.test.ts`: **10/10 PASS**
