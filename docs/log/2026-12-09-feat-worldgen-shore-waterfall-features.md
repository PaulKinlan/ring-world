# 2026-12-09 — Deterministic `'shore'` and `'waterfall'` notable features (`#1137`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-world`)  
**Branch:** `antigravity/feat-worldgen-shore-waterfall-features`  
**Issue:** `#1137`

## What changed

Completed the deferred M2 follow-up from `docs/tasks/worldgen-notable-features.md` so both `sectorFeatures` and `featuresNear` now emit all seven `@arcward/core` `FeatureKind` values (`peak`, `ridge`, `canyon`, `basin`, `vista`, `shore`, `waterfall`), unlocking `@arcward/address` shore/waterfall naming, Survey Atlas shore/waterfall filters, and `@arcward/sim`'s `thermals/field.ts` waterfall mist updrafts (`#1027`):

- **`packages/worldgen/src/features/probe.ts`:**
  - Added `collectBlockWaterfalls` (scans prepared `ProvinceCarve` segments for wet `dropM >= WATERFALL_DROP_M` and `dropM / len >= WATERFALL_SLOPE`, skipping `SEG_DRY` ephemeral channels) and `findCellWaterfall` (O(1) CSR spatial bucket lookup for 256 m walking cells).
  - Added `probeAdjacentWaterM`, `scoreShoreFeature`, and `scoreWaterfallFeature` using pure deterministic arithmetic / `@arcward/detmath` only.
- **`packages/worldgen/src/features/sector.ts`:**
  - Added `'shore'` coastal headland/cliff/beach candidate collection on the existing coarse sector lattice with 10-step binary bisection toward the waterline so coastal landmarks sit directly on the real shore across all ring scales (from `small` up to `great` 100 km coarse cells), always snapped to dry standable terrain.
  - Added deterministic `'waterfall'` discovery from `provinceCarve` (5 fixed interior sample points on `!needsFineLattice` rings), `fineCarveBlockAt` (up to 3 steepest highland slopes on `needsFineLattice` rings), and flowing rim-wall cascades (`node.cascade === 1` from `provinceNode`, explicitly ignoring dry `cascade === 2` chutes), always snapped to a dry standable viewpoint ledge within sector bounds.
- **`packages/worldgen/src/features/walking.ts`:**
  - Wired O(1) CSR waterfall discovery (`findCellWaterfall`) and coastal/inland-water `'shore'` classification into `getWalkCellFeature` while preserving cache behavior, neighbour independence, and exact `s = 0` seam wrap.
- **`packages/worldgen/src/features/features.test.ts`:**
  - Added TDD tests covering sector-scale & walking-scale `'shore'` landmarks across `small`, `bishop`, `orbital`, and `great` presets (standability + adjacent water verification), steep wet river waterfalls, flowing rim cascades, dry rim-cascade exclusion, and neighbour-order independence.
- **`packages/worldgen/workbench/features.html`:**
  - Enabled the `shore` and `waterfall` legend swatches.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/worldgen` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, `133 files`, `0 issues`): PASS
- `@arcward/worldgen` full Node suite: **31/31 test files, 203/203 tests PASS** (`features.test.ts` **14/14 PASS**):
  - 250 m walking density across all 5 ring classes: **200/200 (100.0%)** (requirement `>= 95%`)
  - `sectorFeatures` (Node, `measureBudget`): `small` `warmWater = 5.54 ms` (`norm 5.54 ms`, runner `1.00`), `great` `warmWater = 18.95 ms` (`norm 18.95 ms`, runner `1.00`) vs **`30 ms` real budget**
  - `featuresNear` warm (Node, `measureBudget`): **`2.046 us`** (`norm 2.046 us`, runner `1.00`) vs **`20 us` real budget**
- `@arcward/worldgen` Chromium worker browser test (`src/features/worker.browser.test.ts`): **2/2 PASS**:
  - `sectorFeatures (small)`: `warmWater = 1.64 ms` (`coldWater = 22.00 ms`, `count = 20`, budget `30 ms`)
  - `featuresNear (small)`: **`0.605 us`** (budget `20 us`)
  - `sectorFeatures (great)`: `warmWater = 6.90 ms` (`coldWater = 11.00 ms`, `count = 20`, budget `30 ms`)
  - `featuresNear (great)`: **`0.890 us`** (budget `20 us`)
- Downstream checks: `@arcward/sim` `src/thermals/thermals.test.ts` (**11/11 PASS**), `@arcward/web` `src/integration/start-view.test.ts` (**20/20 PASS**).
