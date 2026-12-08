# Session log — Issue #735: wire live wet terrain tiles into WaterPass

- **Tool / model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-08
- **Branch:** `antigravity/fix-735-water-tile-forwarding`
- **Closes:** #735

## Problem

On real Apple Metal 3 GPU benchmark runs (`river-noon`, `stormy-sea`), `WaterPass` registered in `apps/web/src/workers/render.ts` (`?flags=water`), yet recorded `gpu.water = 0.00 / 0.00 ms` across all frames because nothing in the live render worker forwarded wet `TileData` (`tile.waterSurface`) from `worldgen` into `WaterPass.upsertTile(...)` or activated `TerrainPass.setSuppressFlatWaterBeforeM(4800)` to preserve seabed/riverbed geometry beneath the water surface.

## Changes

- `apps/web/src/integration/worldgen-link.ts`:
  - Added duck-typed `WaterTileTaker` (`upsertTile`, optional `removeTile`) and `FlatWaterSuppressor` (`setSuppressFlatWaterBeforeM`) matching existing `takesPool`/`takesOverview` patterns (keeping `@arcward/render` decoupled from `@arcward/worldgen`).
  - Generalized the `pool.submit` tile hook (`syncTileHooks` / `detachTileHooks`) so it stays attached while `!bootTerrainEmitted || waterTakers.length > 0` and restores the original `pool.submit` automatically once `bootTerrainEmitted && waterTakers.length === 0`.
  - Enabled `TerrainPass.setSuppressFlatWaterBeforeM(WATER_SUPPRESS_FLAT_BEFORE_M)` (`4800 m`, matching `WaterPass` default `farFadeEndM`) whenever `WaterPass` is active in `onPasses`, resetting it to `0` if `WaterPass` is removed.
  - Filtered forwarded tiles to active `ringKey`, `0 <= level <= WATER_MAX_TILE_LEVEL` (`level 4` = `1024 m` tile edge, covering the 4.8 km far-fade distance without stacking 2 km..524 km coarse ancestor tiles as full-horizon alpha-blended overdraw), and added bounded quadtree ancestor pruning (`WATER_COVERED_MAX = 4096`) that evicts a resident parent tile via `removeTile` once all 4 child tiles (wet or dry) have arrived.
- `apps/web/src/integration/worldgen-link.test.ts`:
  - Added unit tests covering wet tile forwarding, dry / coarse (`level > 4`) / stale-ring filtering, quadtree ancestor pruning (`removeTile`) and late-parent suppression, `setSuppressFlatWaterBeforeM(4800)` activation & reset, and `pool.submit` restoration when `WaterPass` is removed.

## Real Apple Metal 3 GPU verification

Measured with `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/tool-bench run bench -- --duration 6 river-noon stormy-sea` on Chrome `159.0.8154.6` (`apple · metal-3`, `1280x720`):

| Scene (preset) | Before (`18ec21f`) `gpu.water` p50 / p95 | Raw all-LOD forwarding `gpu.water` p50 / p95 | Final (`level <= 4` + ancestor pruning) `gpu.water` p50 / p95 / max | Frame p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- |
| `river-noon` (`low`, 148 samples) | `0.00 / 0.00 ms` | `3.55 / 6.83 ms` | **`0.68 / 0.73 / 0.73 ms`** | `16.67 / 17.83 ms` (60 fps) | `0` |
| `stormy-sea` (`high`, 164 samples) | `0.00 / 0.00 ms` | `5.87 / 6.50 ms` | **`1.99 / 2.56 / 2.58 ms`** | `16.67 / 16.67 ms` (60 fps) | `0` |

## Checks run

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web run typecheck`: PASS
- `pnpm --filter @arcward/web run lint`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts`: PASS
