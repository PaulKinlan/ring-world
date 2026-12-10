# 2026-12-10 — M3/M4/M6 Transit O'Neill Option B Glass Exclusion, Land-Strip Anchoring & Pluggable Generator Material Honesty (`packages/worldgen/src/transit/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-transit-optionb`
- **Scope:** Strictly `packages/worldgen/src/transit/{option-b.ts,option-b.test.ts,lattice.ts,route.ts,index.ts,public.ts}` + this log file (zero edits to `packages/core`, `packages/worldgen/src/generators/`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`; **100% bit-exact preservation for `'ring-v1'` golden & WASM parity tests**).

## What changed
1. **`packages/worldgen/src/transit/option-b.ts` (new):**
   - Pure `@arcward/detmath` + `@arcward/core`, zero-alloc O'Neill Option B glass-strip & mullion seam-margin exclusion (`TRANSIT_ONEILL_SEAM_MARGIN_PHASE = 0.025`, `resolveTransitOptionBBandPairs` normalizing even `6` & odd `3` -> `3L+3W`, `isTransitPhaseInOptionBWindow`, `isTransitPosInOneillOptionBWindow`).
   - Deterministic shortest-arc Land-Strip anchor snap (`snapTransitAbsSToOneillLandStrip`) + search-window bound (`maxTransitOptionBSnapM`), returning exact identity on open rings and Option A continuous-land cylinders.
2. **`packages/worldgen/src/transit/lattice.ts` & `route.ts`:**
   - Snaps Option B station anchors cleanly onto solid Land Strips inside `stationAnchorSU`, guards every dry-probe offset in `materializeStation` against glass bays/mullion seams, widens `stationsNear`'s column search pad by `maxTransitOptionBSnapM` so snapped hubs are always discovered, and routes Option B cylinders cleanly through the TS A* path while preserving full WASM acceleration & 0-ULP parity on open rings / Option A.
   - Adds pluggable-generator `materialAt` honesty inside `materializeStation` so non-`'ring-v1'` `'surface-hub'` stations never spawn on `water` or `foundation` (`ring-v1` untouched bit-for-bit).
3. **`packages/worldgen/src/transit/{index.ts,public.ts,option-b.test.ts}`:**
   - Exports new helpers cleanly via existing `packages/worldgen/src/index.ts` re-export.
   - Pins even `6`/odd `3` Option B Land-Strip anchoring, `stationsNear` discovery, and `findTransitRoute` across `oneill-banded-v1`, `ring-v1` on Option B, and `limestone-cenotes-v1` on Option B; non-water/non-foundation `'surface-hub'` grounding across `sea-stacks-v1`, `limestone-cenotes-v1`, `badlands-hoodoos-v1`, and `glacial-lagoons-v1`; and Rule-9 budgets.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/transit/`: **16 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/transit/`: **4/4 files, 20/20 PASS (`3.60 s`)**
  - `golden.test.ts`: **100% bit-exact PASS**
  - `wasm.test.ts`: **4/4 PASS** (0-ULP `'ring-v1'` WASM parity, `3.46x` speedup)
  - `transit.test.ts`: **11/11 PASS** (`stationsNear = 0.0016 ms`, `findTransitRoute = 0.0228–0.2663 ms`)
  - `option-b.test.ts`: **4/4 PASS** (`check(4096) = 0.1985 ms`, `snap(4096) = 0.1551 ms`, `factor = 1.00`)
