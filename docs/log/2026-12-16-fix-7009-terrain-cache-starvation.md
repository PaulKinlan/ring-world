# 2026-12-16 — Fix TileStreamer cache-pinning deadlock after flight (#7009)

## Problem
Flying to `gosni-monbol/vas-bis/130.596,-0.158?t=0.251&look=330.9,20.1&class=small&terrainVersion=2` and landing on a high-resolution viewport with a 256-layer terrain tile cache could leave near `L0–L2` tiles permanently stuck in `TileStreamer.#ready` while rendering the hillside from a coarse `L8–L12` fallback ancestor 35–60 m below V2 surface height. Because `TreePass` uses its own independent `PlantTilePool` (without fallback roots or auxiliary pinning), trees rendered at exact V2 height while the terrain underneath remained stuck on the coarse fallback until page reload.

## Root Cause
1. `TileStreamer.update` (`packages/render/src/terrain/stream.ts`) pinned safety `L12` roots, morph `L+1` parents, and up to 25 off-screen look-ahead surround `L12` roots (`updateTerrainLookAhead`) in `protectedRootLayers` with no distinction from actively drawn layers.
2. Off-screen surround roots were scheduled at `SURROUND_ROOT_PRIORITY_BASE = -2_000` with `isPrefetch = false`, preempting active visible near `L0–L6` tiles and continuing to request new roots even when the cache was full.
3. When `cache.allocate()` returned `null`, `TileStreamer` only unpinned `fbLayer` if `(fallbackDeps.get(fbLayer) ?? 0) <= 1` and `!protectedRootLayers.has(fbLayer)`. It never reclaimed non-drawn auxiliary layers, never replaced a sole-dependent `L12` root fallback in place, and never evicted a strictly lower-priority distant exact leaf to admit an urgent near `L0–L2` leaf.

## Changes
- Added `packages/render/src/terrain/stream-evict.ts` implementing `allocateWithPressureEviction`, a 4-tier zero-allocation eviction fallback used strictly for required visible draws (`isSelectedLeaf || isFallback`):
  - **Tier 1a**: Evict a non-drawn auxiliary layer (off-screen surround root or morph parent) not in `exactLayers` or `fallbackDeps`.
  - **Tier 1b**: Evict a non-drawn safety `L12` root not in `exactLayers` or `fallbackDeps`.
  - **Tier 2**: Replace a sole-dependent fallback ancestor in place (`fallbackDeps <= 1`, `!exactLayers`), even if it is an `L12` root.
  - **Tier 3**: Evict the least-urgent drawn exact leaf (`fallbackDeps === 0`, `isFallback || victimPrio > itemPriority + 0.5`) so urgent near `L0–L2` leaves always converge.
- Extracted priority helpers into `packages/render/src/terrain/stream-priority.ts` (re-exported from `stream.ts`) to keep `stream.ts` below its 844-LOC ceiling (`813` LOC).
- Updated `packages/render/src/terrain/stream.ts`:
  - Separated auxiliary layers (`#auxLayers`) from safety roots (`#protectedRootLayers`) and tracked exact leaf priorities (`#exactPriority`).
  - Changed `SURROUND_ROOT_PRIORITY_BASE` from `-2_000` to `10_000` (ahead of `20_000` speculative prefetch, behind active near tiles) and skipped requesting new non-resident surround roots when `cache.size >= cache.capacity - 8`.
  - Restricted forced pressure eviction and `cacheUnderPressure` to required visible draws; non-required auxiliary completions drop cleanly from `#ready` if the cache is full.
  - Avoided marking newly uploaded hole-filling fallback roots as evictable auxiliary layers on their upload frame, and guarded `slot.layer !== fbLayer` when unpinning drained fallbacks.
- Added deterministic regression tests in `packages/render/src/terrain/stream.test.ts` covering saturated 256-slot flight descent on `gosni-monbol` (`2880x1640`, `low`) and Tier 2/3 eviction + surround-root throttling.

## Related Issues Filed
- `#7009`: TileStreamer cache-pinning deadlock (this fix).
- `#7010`: `instant-class-switch` and `system-space` Orrery drop `terrainVersion=2` back to V1.
- `#7011`: `packages/worldgen/src/life/placement/place.ts` stale candidate scratch if `runPass2BatchWasm` returns `null`.

## Verification
- Targeted Node tests: `stream.test.ts`, `cache.test.ts`, `select.test.ts`, `pass-lifecycle.test.ts` (77/77 passing).
- Live Playwright WebGPU flight-and-land verification on `gosni-monbol/vas-bis` (`2160x1230 · low`, 256-slot cache, `terrainVersion=2`): climbed and flew into the wooded hillside (`vas-bis · 82 m`) and coastline (`vas-bis · 3 m`) and switched to `Walk` — every tree, bush, rock, and grass blade stayed grounded with steady green frame times.
- Full `pnpm check` verified on the final PR head commit (receipt recorded on PR `#7014`).
