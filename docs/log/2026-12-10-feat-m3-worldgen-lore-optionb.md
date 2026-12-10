# 2026-12-10 — M3/M4 Lore O'Neill Option B Glass Exclusion, Land-Strip Snapping & Pluggable Generator Grounding (`packages/worldgen/src/lore/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-lore-optionb`
- **Scope:** Strictly `packages/worldgen/src/lore/{option-b.ts,option-b.test.ts,inscriptions.ts,types.ts,index.ts,public.ts}` + this log file (zero edits to `packages/core`, `packages/worldgen/src/generators/`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`; **100% bit-exact preservation for `'ring-v1'` golden & WASM parity tests**).

## What changed
1. **`packages/worldgen/src/lore/option-b.ts` (new):**
   - Pure `@arcward/detmath` + `@arcward/core`, zero-alloc O'Neill Option B even `6`/odd `3` (`3L+3W`) glass-strip & `0.025` mullion seam exclusion (`LORE_ONEILL_SEAM_MARGIN_PHASE`, `resolveLoreOptionBBandPairs`, `isLorePhaseInOptionBWindow`, `isLorePosInOneillOptionBWindow`) + deterministic shortest-arc Land-Strip snap (`snapLoreAbsSToOneillLandStrip`).
   - Pluggable-generator grounding helper `groundLoreSitePos(ctx, pos)` routing through `resolveNonDefaultGenerator(ctx.spec)` (`customGen.heightAt` & `customGen.materialAt`, falling back to `heightAt` / `materialAt`), snapping Option B glass bays onto Land Strips, and probing locally for dry non-water/non-foundation ground.
2. **`packages/worldgen/src/lore/{inscriptions.ts,types.ts,index.ts,public.ts}`:**
   - Filters Option B glass-bay `opts.landmarks` entries and snaps O(1) builder-vault lattice anchors onto solid Land Strips inside `findNearestLandmark`.
   - Automatically snaps Option B glass-bay monuments off glass bays (and grounds monuments when `opts?.groundToTerrain === true`) inside `generateSiteInscription` while keeping open-ring default calls **100% bit-exact & `< 5 us`**.
   - Exports `LORE_ONEILL_SEAM_MARGIN_PHASE`, `resolveLoreOptionBBandPairs`, `isLorePosInOneillOptionBWindow`, `snapLoreAbsSToOneillLandStrip`, `groundLoreSitePos`, and `type GroundedLoreSite`.
3. **`packages/worldgen/src/lore/option-b.test.ts` (new):**
   - Pins even `6`/odd `3` Option B normalization, monument Land-Strip snapping & glass-bay decoy filtering across `oneill-banded-v1`, `ring-v1` on Option B, and `mangrove-deltas-v1` on Option B; bit-exact active-generator terrain grounding across all 6 newest live generators (`sea-stacks-v1`, `limestone-cenotes-v1`, `badlands-hoodoos-v1`, `glacial-lagoons-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, `listWorldGenerators().length >= 24`); and Rule-9 budgets.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/lore/`: **16 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/lore/`: **4/4 files, 13/13 PASS (`921 ms`)**
  - `golden.test.ts`: **100% bit-exact PASS (`9 ms`)**
  - `wasm.test.ts`: **3/3 PASS (`5.04x` WASM speedup, 0-ULP parity)**
  - `lore.test.ts`: **5/5 PASS (`generateSiteInscription = 3.32 us/call` vs `50 us` budget)**
  - `option-b.test.ts`: **4/4 PASS (`check(4096) = 0.1916 ms`, `snap(4096) = 0.1445 ms`, `factor = 1.00`)**
