# Log: Modularize `packages/render/src/trees/residency.ts` (#6976)

- **Issue:** #6976 (Refs #5374)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-trees-residency-split-6976`

## Changes

Split `packages/render/src/trees/residency.ts` (`1,298` LOC, `0` inline WGSL) into five strictly acyclic submodules (`<= 600` LOC each) and graduated `packages/render/src/trees/residency.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,298` allowlist cap LOC):

- `packages/render/src/trees/residency.ts` (`461` LOC): `PlantResidency` streaming controller (`update`, `preload`, `refreshTiles`, `cancelPending`, `reset`, `reconfigure`, `setJobClient`) preserving every public member and re-exporting all module exports identically.
- `packages/render/src/trees/residency-shared.ts` (`160` LOC): constants (`PLANT_TILE_EDGE_M`, `MAX_INSTANCES_PER_TILE`, `PACKED_TREE_INSTANCE_U32S`, `PACKED_TREE_INSTANCE_BYTES`, `MAX_PACKED_TREE_SCALE`), O'Neill Option B glass-bay predicates (`treeOneillBandPairCount`, `isTreePosInOneillWindow`, `isPlantSpanStrictlyInOneillWindow`, `isPlantSpanStrictlyInOneillLand`, `PlantOneillWindowFilter`), and `qualityTreeResidencyConfig` / `TreeResidencyConfig`.
- `packages/render/src/trees/residency-pack.ts` (`245` LOC): 16-byte GPU plant instance packing (`packPlantTile`, `packPlantTileTs`, `PackedTileMeta`) and inverse unpacker (`unpackPlantInstance`, `UnpackedPlantInstance`).
- `packages/render/src/trees/residency-select.ts` (`341` LOC): nearest-first level-2 tile selection with WASM fast path + pure-TS wedge culling fallback (`selectPlantTilesInto`, `selectPlantTilesTs`, `createPlantSelectScratch`, `SelectedPlantTile`, `PlantSelectScratch`, `PlantSelectParams`).
- `packages/render/src/trees/residency-pool.ts` (`194` LOC): fixed-capacity O(1) LRU slot pool with same-frame pin protection (`PlantTilePool`, `PlantTileSlot`).
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/trees/residency.ts": 1298`.

## Verification

- `pnpm exec biome check --write` passed.
- `node tools/check/src/cli.ts` passed (`24/24` repo checks).
- `pnpm --filter @arcward/render exec tsc --noEmit` passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/ src/groves/ src/frame/passes-lazy.test.ts` passed (`13` test files, `100` tests).
- Stage-1 off-GPU workspace gate (`pnpm check --strict --browser=none`) and Stage-2 Chromium + `@arcward/tool-bench test:browser` (`17/17` visual refs) recorded on the PR.
