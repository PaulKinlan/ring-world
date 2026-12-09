# 2026-12-09 — Defensive guards for worldgen `{features,models,transit,volume}/`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-worldgen-features-models-transit-volume-guards`
- **Issue / Refs:** `Refs #1644` (board `#5199`)

## What changed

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
4. **`packages/worldgen/src/volume/{codec,types,foundation,store,raycast,ground,field,wasm/runtime}.ts`**
   - Added typed-array (`Int8Array`/`Uint8Array`) and `-0` header normalization checks in `encodeVolumeChunk`.
   - Hardened `normaliseSU`, `chunkKeyAt`, `dequantiseSdf`, `baseFoundationHeightAt`, `foundationHeightAt`, `subsurfaceMaterialAt`, `VolumeStore` brush/key validation, `raycastVolume`, and `groundWithVolume` (`isFinitePos` array check + `scanColumnSurface` WASM trap fallback).
   - Hardened `baseDensityAt`, `sampleDensityAt`, `sampleVolumeInto`, and `fillPaddedChunk` against malformed `ctx`/`store`/`key`/`out`, `spanVoxels > 64` allocation spikes, non-finite `knownGroundH`/`knownFoundationH` hints, and WASM `fillPaddedVoxels` traps (`try/catch` fallback to TS).
   - Wrapped `evalBaseHeightWasm`, `fillBaseGridRectWasm`, and `evalBaseFoundationWasm` with malformed-input guards and `try/catch` fallbacks.
5. **Regression tests (Node Vitest)**
   - Added guard and `-0` assertions in `models/sites.test.ts`, `transit/transit.test.ts`, `features/features.test.ts`, and `volume/guards.test.ts` (0 raw `performance.now()` calls).

## Verification

- `pnpm biome check --write packages/worldgen/src/models packages/worldgen/src/transit packages/worldgen/src/features packages/worldgen/src/volume` -> `Checked 43 files`, 0 errors.
- `pnpm --filter @arcward/worldgen lint` (`biome check .`) -> `Checked 274 files`, 0 fixes needed.
- `pnpm --filter @arcward/worldgen typecheck` (`tsc --noEmit -p tsconfig.json`) -> PASS.
- `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node` -> `63 passed | 1 skipped (64)` test files, `369 passed | 1 skipped (370)` tests in `15.65s` (1 pre-existing skip in `src/overview/picture.test.ts`), including all golden and WASM parity suites.
