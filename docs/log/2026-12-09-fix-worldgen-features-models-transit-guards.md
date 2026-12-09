# 2026-12-09 — Defensive guards for worldgen `{features,models,transit}/`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-worldgen-features-models-transit-guards`
- **Issue / Refs:** `Refs #1644` (board `#5269`)

## What changed

Split out from `antigravity/fix-worldgen-features-models-transit-volume-guards` with `0` edits to `volume/`:

1. **`packages/worldgen/src/models/sites.ts`**
   - Rejected array `TileKey` and malformed/null/array `RingContext` inputs safely in `settlementBeltAt`, `clusterChanceAt`, and `modelSitesFor` before invoking `WeakMap.get`/`set`.
   - Normalized `-0` in `modelSitesFor` output keys (`ts` and `tu`) to `+0` without altering any finite placement or cluster scoring math.
2. **`packages/worldgen/src/transit/{lattice,route,wasm/runtime}.ts`**
   - Hardened `ringPosFromAbs`, `ringPosAbsS`, `getTransitLayout`, `stationAnchorSU`, `stationById`, and `stationsNear` against null/array `ctx`/`pos`/`layout`, degenerate `halfWidthM`/`circumferenceM`, and non-finite `builderPeriodS`, and eliminated `-0` in returned `RingPos`, wrapped `absS`, rim/interior `rowBaseU`, and `stationAnchorSU` coordinates.
   - Hardened `findTransitRoute` and `buildTransitRoute` against null/array `ctx`, degenerate `widthM <= 0`, and `stationCount <= 1`.
   - Guarded `syncLayout` and `fillAnchorArraysWasm` in `transit/wasm/runtime.ts` against malformed layouts, non-finite row arrays, and non-`Float64Array` outputs.
3. **`packages/worldgen/src/features/{walking,sector,probe,wasm/runtime}.ts`**
   - Rejected array `ctx`/`pos`/`spec` payloads across `featuresNear`, `sectorBoundsFor`, and `sectorFeatures`.
   - Eliminated `-0` leakage and added null/array/non-finite guards in `normaliseRingPos`, `makeNormPos`, `posToAbsS`, `probeStandableAbs`, `snapToStandableNearTs`, `snapToStandableNear`, `collectBlockWaterfalls`, and `findCellWaterfall`.
   - Added malformed `ctx`/typed-array checks in `features/wasm/runtime.ts` (`fillSectorBaseHeightsWasm`, `evalBaseHeightAbsWasm`, `evalVistaEye17Wasm`, `evalStencil8Wasm`, `snapFindBaseCandidateWasm`).
4. **Regression tests (Node Vitest)**
   - Added guard and `-0` assertions in `models/sites.test.ts`, `transit/transit.test.ts`, and `features/features.test.ts` (0 raw `performance.now()` calls).

## Verification

- `pnpm biome check --write packages/worldgen/src/models packages/worldgen/src/transit packages/worldgen/src/features` -> `Checked 27 files`, 0 errors.
- `pnpm --filter @arcward/worldgen lint` (`biome check .`) -> `Checked 282 files`, 0 fixes needed.
- `pnpm --filter @arcward/worldgen typecheck` (`tsc --noEmit -p tsconfig.json`) -> PASS.
- `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node` -> `65 passed | 1 skipped (66)` test files, `375 passed | 1 skipped (376)` tests in `13.69s` (1 pre-existing skip in `src/overview/picture.test.ts`), including all golden and WASM parity suites.
