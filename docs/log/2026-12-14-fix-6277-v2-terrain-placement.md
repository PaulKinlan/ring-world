# Fix `terrainVersion: 2` floating/submerged trees and V1 WASM fast-path bypasses (#6277)

[antigravity] Investigated floating tree trunks and trees standing across open water on default bare `/` rings (which roll `terrainVersion: 2` since `#5950`).

## Root cause

`generateTile` (`packages/worldgen/src/terrain/tile.ts`) and `evalBaseHeightNormalised` (`packages/worldgen/src/terrain/layers.ts`) dispatch V2 warped/multifractal terrain when `resolveTerrainVersion(ctx) === 2`, which shifts hills and shorelines by up to ~1 km via the 4,096 m domain warp (`V2_WARP_STRENGTH = 0.24`).

However, six V1-only base-height fast paths in `packages/worldgen` did not check `resolveTerrainVersion(ctx)` and evaluated unwarped V1 elevations on V2 worlds:

- `packages/worldgen/src/life/placement/place.ts` (`canUsePass2Batch` -> `runPass2BatchWasm`) and `density.ts` (`evalCellTerrainProb` WASM / hoisted single-province paths) — placed all trees at V1 elevations while terrain and water rendered V2 elevations.
- `packages/worldgen/src/water/wasm/runtime.ts` (`ensureRingTables`)
- `packages/worldgen/src/fauna/wasm/runtime.ts` (`ensureRingTables`)
- `packages/worldgen/src/telescope/wasm/tables.ts` (`ensureBaseTables`)
- `packages/worldgen/src/features/wasm/tables.ts` (`populateRingTables`)
- `packages/worldgen/src/volume/wasm/runtime.ts` (`syncBaseContext`)

## Changes

- Gated every V1-only base-height fast path listed above on `resolveTerrainVersion(ctx) !== 2`, matching `packages/worldgen/src/journeys/wasm/runtime.ts`, so V2 worlds fall through transparently to canonical `evalBaseHeightNormalised` / `evalBaseHeightV2Normalised` while preserving bit-exact V1 performance and parity.
- Added regression coverage in `packages/worldgen/src/life/placement/v2-grounding.test.ts` verifying V2 tree grounding (`exactH > waterLevelM`, `hInst` within `[exactH - 0.75, exactH]`, non-water/foundation material) across multiple rings/tiles and confirming V1-only WASM fast paths return `false`/`null` for V2 contexts.
