# Log: Extend water horizon to 14–16.1 km (L6) and wire TerrainPass tile source to GroundCoverPass (`#1068`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** `#1068`
- **Branch:** `antigravity/fix-1068-worldgen-link-water-groundcover`

## What I did

Fixed two visual and streaming integration gaps strictly inside `apps/web/src/integration/worldgen-link.ts` + `worldgen-link.test.ts` (zero edits to `packages/render/**` or `packages/core/**`):

1. **Eliminated the 4.8 km circular sea cutoff ring and missing `level 5` coastal cutouts (`apps/web/src/integration/worldgen-link.ts`):**
   - Raised `WATER_SUPPRESS_FLAT_BEFORE_M` from `4800` to `14_000` with matching `WATER_FAR_FADE_END_M = 16_100` (`Math.round(WATER_SUPPRESS_FLAT_BEFORE_M * 1.15)`, matching `terrain.wgsl`'s `suppressBefore * 1.15` crossfade).
   - Raised `WATER_MAX_TILE_LEVEL` from `4` (`1024 m`) to `6` (`4096 m`), forwarding `level 5` and `level 6` tiles to `WaterPass` so high-altitude views no longer drop `level 5/6` wet tiles inside the suppressed flat-water radius (eliminating the bare beige rectangular seabed cutout visible at `h = 1200 m`).
   - Added optional `setFarFade?(startM: number, endM: number): void` to `WaterTileTaker` and synchronized `wt.setFarFade?.(WATER_SUPPRESS_FLAT_BEFORE_M, WATER_FAR_FADE_END_M)` inside `onPasses` (wrapped in `try/catch` with `obs.error`).

2. **Wired `TerrainPass`'s shared GPU tile cache into `GroundCoverPass.setTerrainSource(...)` (`apps/web/src/integration/worldgen-link.ts`):**
   - Added duck-typed discovery of `TerrainPass.getTerrainTileSource()` / `terrainTileSource` (checking `{ heightView, slopeView, materialView, lookupSlot }`) in `onPasses` and passed it to every `GroundCoverPass` exposing `setTerrainSource(...)` (passing `null` when no terrain pass is mounted, isolated with `try/catch`).
   - Eliminates `GroundCoverPass`'s duplicate `FallbackTerrainSource` `genTile` requests and walking pop-in by reading directly from `TerrainPass`'s already-resident GPU tile cache.

3. **Unit tests (`apps/web/src/integration/worldgen-link.test.ts`):**
   - Added regression test covering `WATER_SUPPRESS_FLAT_BEFORE_M === 14_000`, `WATER_FAR_FADE_END_M === 16_100`, `WATER_MAX_TILE_LEVEL === 6`, `setFarFade(14_000, 16_100)` + `setSuppressFlatWaterBeforeM(14_000)` synchronization, `level 5/6` wet tile forwarding (with `level 7` still skipped), `GroundCoverPass.setTerrainSource` wiring + `null` fallback + throwing-pass isolation.

## Verified Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck`: PASS (browser + node)
- `pnpm --filter @arcward/web run lint`: PASS (`196` files, `0` issues)
- `pnpm --filter @arcward/web run build`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts`: PASS (`1/1` file, `23/23` tests)
- Live Chrome Apple Metal 3 BEFORE/AFTER captures (`1280×720 high`, `0` errors) on `ref-from-the-ridge` (`h=1000 m`) and archipelago coast (`h=1200 m`):
  - Missing `level 5` beige rectangular cutout on the right edge is completely gone.
  - Hard `4.8 km` circular sea ring is pushed seamlessly out to the `14–16.1 km` horizon.
- `pnpm bench --visual --hardware`: **4/4 PASS** on Apple Metal 3 (`ref-first-light` 0.08%, `ref-from-the-ridge` 0.01%, `ref-into-the-star` 0.13%, `ref-long-dusk` 0.02%).
