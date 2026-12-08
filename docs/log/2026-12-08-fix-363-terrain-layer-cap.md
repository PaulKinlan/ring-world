# 2026-12-08 — Fix `#363`: bound terrain tile selection to `TerrainCache.capacity`

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Issue:** `#363` (`bug(render/terrain): high quality horizontal view exceeds default 256 maxTextureArrayLayers (missingDraws > 0)`)
- **Branch:** `antigravity/fix-363-terrain-layer-cap` (branched from `origin/main` `6b4c696`)

## Root cause

When `device.limits.maxTextureArrayLayers` stays at the WebGPU baseline default (`256`), `TerrainCache` clamps `qualityTerrainConfig('high', maxLayers)` capacity to `256`. On a wide `orbital` ring (`widthM = 600_000`), a low level horizontal camera (`alt = 6 m`, `pitch = 0.04`, `fovRad = 1.15`) at `quality = 'high'` selected `276` tiles at `1920×1080` (`lodC = 4.069`) and `372` tiles at `2560×1440` (`lodC = 5.200`). Because `selectedCount > cache.capacity`, every resident texture array layer stayed pinned each frame, leaving horizon tiles permanently unallocated (`missingDraws > 0`) and blocking queued uploads in `readyQueue`.

## Fix

- [`packages/render/src/terrain/select.ts`](../../packages/render/src/terrain/select.ts):
  - Exported `MIN_LOD_MULTIPLIER = 3.5` (shared with `computeLodMultiplier`, preserving `C > 2 * sqrt(2)` for 2:1 quadtree balance and aligned morph bands).
  - Added optional `maxTiles?: number` to `SelectParams`.
  - When the initial traversal stays within `maxTiles`, `selectTilesInto` returns immediately with bit-for-bit identical output and zero extra traversal.
  - When exceeded, `selectTilesInto` first binary-searches `lodC` across `[MIN_LOD_MULTIPLIER, baseLodC]` (6 steps, recomputing `computeMorphStartRatio(lodC)` each pass) to keep the full horizon and strict CDLOD invariants intact.
  - Only if the view still exceeds `maxTiles` at `MIN_LOD_MULTIPLIER`, it binary-searches the effective draw distance across `[0, baseDrawDist]` (12 steps; clamping `scratch.count = cap` in the degenerate `dist = 0` exact-corner case with tiny `cap`).
- [`packages/render/src/terrain/pass.ts`](../../packages/render/src/terrain/pass.ts):
  - Passed `sp.maxTiles = cache.capacity` into `selectTilesInto` so `TerrainPass` cannot pin more selected leaves than available array layers on baseline `256`-layer adapters while scaling automatically when higher `maxTextureArrayLayers` capacities are configured.
  - Verified against `TileStreamer.update` (`packages/render/src/terrain/stream.ts`): with `selectedCount <= cache.capacity`, `pinned = (selectedCount - k) + m <= cache.capacity - (k - m)`, so whenever no free slot exists every fallback-only ancestor has `fallbackDeps === 1` and is released in place.
- [`packages/render/src/terrain/select.test.ts`](../../packages/render/src/terrain/select.test.ts):
  - Added regression test covering the exact `#363` `orbital` (`widthM = 600_000`) camera at `1920×1080` and `2560×1440`, checking `<= 256` tiles, full horizon preservation, level-0 underfoot tile, 2:1 neighbour delta `<= 1`, `lodC >= MIN_LOD_MULTIPLIER`, aligned `L / L+1` morph boundary (`coarse.distanceM >= fine.morphEnd`), tight-cap draw-distance fallback (`maxTiles = 64`), `maxTiles = 0`, and bit-for-bit equality for already-fitting views.

## Measured selection output (`orbital`, `widthM = 600_000`, `high`, `fovRad = 1.15`, `alt = 6 m`, `pitch = 0.04`)

| Viewport | Unbounded | Bounded (`maxTiles = 256`) |
| --- | --- | --- |
| `1920×1080` | `276` tiles (`lodC = 4.069`, `maxDist = 585,478 m`) | `253` tiles (`lodC = 3.944`, `maxDist = 585,478 m`) |
| `2560×1440` | `372` tiles (`lodC = 5.200`, `maxDist = 585,478 m`) | `253` tiles (`lodC = 3.952`, `maxDist = 585,478 m`) |
| `1920×1080` (`maxTiles = 64`) | `276` tiles | `61` tiles (`lodC = 3.500`, `maxDist = 1,109 m`) |

## Verification

- `npx biome check` on `packages/render/src/terrain/{select.ts,select.test.ts,pass.ts}` — pass (0 errors/warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass.
- `pnpm --filter @arcward/render exec vitest run src/terrain/select.test.ts src/terrain/cache.test.ts src/terrain/stream.test.ts` — pass (`3/3` files, `25/25` tests).

## Follow-up

- Once both PR `#344` (`#85` `render-trees`) and this PR are merged to `main`, remove the temporary `terrainLowWrapper` workaround in `packages/render/src/trees/workbench.worker.ts` in a small follow-up PR.

### Round 2 Copilot review fix (`2026-12-08T14:50Z`)

- Addressed `PRRT_kwDOWKvz287BPu6r` (`packages/render/src/terrain/select.ts`): seeded the draw-distance fallback lower bound `lo` at `Math.min(hi, Math.hypot(rimDistU, dz))` (camera-to-reference distance clamped to the requested horizon) and widened `DIST_CAP_SEARCH_STEPS` from `12` to `16` so small positive tile caps (e.g. `maxTiles: 16` or `1` with `frustumCull: false` and `alt = 6 m`) retain the underfoot tile instead of collapsing to `lo = 0`.
- Added regression coverage for `maxTiles: 1` and `maxTiles: 16` (`frustumCull: false`) in `packages/render/src/terrain/select.test.ts`.
