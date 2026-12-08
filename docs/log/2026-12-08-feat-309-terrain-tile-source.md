# 2026-12-08: expose read-only TerrainTileSource handle on TerrainPass (Refs #309)

Agent: Antigravity (`gemini-4-neon`). Implements the `@arcward/render` half of #309 while PR #421 is still open on `apps/web/src/integration/worldgen-link.ts`.

## What changed

- `packages/render/src/terrain/pass.ts`:
  - Exported `TerrainTileSource` interface exposing read-only `ringKey`, `heightView`, `slopeView`, `materialView`, `generation`, `capacity`, `residentTiles`, and `lookupSlot(key, ringKey?)` (strictly assignable to `GroundCoverTerrainSource` in `packages/render/src/groundcover/terrain-source.ts`).
  - Added cached read-only `terrainTileSource` getter and `getTerrainTileSource()` alias on `TerrainPass`, returning `null` before `init()` / after `destroy()`.
  - The handle delegates dynamically to the active `GpuTileCache` and `#ringKey` (zero per-frame allocation), so ring switches (`setRing`, `setJobPool`), quality reconfigurations (`cache.reconfigure` view replacement + `generation` bump), and tile uploads stay live on the same handle without re-wiring.
  - `lookupSlot` uses `cache.pool.get` (does not mutate LRU order) and guards against stale post-`destroy()` handles by checking `this.#cache === cache`.
- `packages/render/src/index.ts`:
  - Re-exported `type TerrainTileSource` and `type TileSlot` as part of `@arcward/render`'s public API so `apps/web/src/integration/worldgen-link.ts` can wire `groundCover.setTerrainSource(terrain.terrainTileSource)` without internal imports.
- `packages/render/src/terrain/pass.browser.test.ts`:
  - Added browser WebGPU test verifying `terrainTileSource` / `getTerrainTileSource()` lifecycle (`null` before `init`, stable cached handle after `init`, compile-time + runtime `GroundCoverTerrainSource` assignability, read-only `lookupSlot` with default/explicit/mismatched `ringKey`, live `GroundCoverPass` clump rendering directly from `TerrainPass`'s shared GPU tile cache, live `setRing` updates, and post-`destroy()` safety).

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render lint` & `typecheck`: clean (138 files, 0 issues).
- `pnpm --filter @arcward/render exec vitest run src/terrain/pass.browser.test.ts -t "terrainTileSource"`: passed (`42 ms`, WebGPU Metal 3).
- `TURBO_SCM_BASE=origin/main pnpm check`: **6/6** affected Turbo tasks passed in `36.4 s` (0 cached; `@arcward/render` 41/41 test files + `@arcward/web` 21/21 isolated + 6/6 copy-fallback).

## Downstream follow-up

- Uses `Refs #309` because PR #421 is currently open and touches `apps/web/src/integration/worldgen-link.ts`. Once PR #421 and this PR merge, a small follow-up wiring `groundCover.setTerrainSource(terrain.terrainTileSource)` in `worldgen-link.ts` `onPasses` will close #309.
