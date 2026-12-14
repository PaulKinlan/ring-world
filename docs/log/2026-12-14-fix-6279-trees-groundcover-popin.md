# Fix tree & groundcover pop-in (#6279)

- **Date:** 2026-12-14
- **Author:** `[antigravity]`
- **Issue:** #6279
- **Branch:** `antigravity/fix-6279-trees-groundcover-popin`

## Root causes fixed

1. **Groundcover far-thinning binary grass pop (`packages/render/src/groundcover/scatter.wgsl`):**
   - `farKeep` previously discarded grass cells at a hard binary hash threshold (`hash >= farKeep`), causing tufts at 100% height to pop in/out across 26–67.5 m as the camera moved.
   - Replaced with a continuous `farThinScale = smoothstep(thinU - 0.18, thinU, farKeep)` ramp (preserving the early-out when `farKeep <= thinU - 0.18` so compute/draw work stays bounded) multiplied into `rawCellHeightM`.
2. **Groundcover rock radius cutoff pop (`packages/render/src/groundcover/scatter.wgsl`):**
   - Rocks previously vanished abruptly at `radiusM >= minRockRad` (up to 0.16 m radius / 32 cm diameter at range).
   - Smoothly tapered `radiusM *= smoothstep(minRockRad, minRockRad * 1.6, radiusM)` before culling at `radiusM >= 0.015`.
3. **Groundcover 50 m/s flight speed cutoff pop (`packages/render/src/groundcover/cell.ts`):**
   - Added a smooth C1 range and fade-start taper across 35–50 m/s (`GROUNDCOVER_SPEED_TAPER_START_MPS` to `MAX_GROUNDCOVER_SPEED_MPS`) so grass and rocks recede smoothly before disabling above 50 m/s.
4. **Tree impostor 45-degree azimuth snap (`packages/render/src/trees/cull.wgsl`, `impostor-draw.wgsl`, `pass.ts`):**
   - Passed continuous normalized azimuth `azNorm = fract(az / TWO_PI)` instead of quantized `azIdx / 8` from `csScatter`, and added shared `computeImpostorAtlasUvFromParams` with IGN dithering across adjacent azimuth slices in `[0.2, 0.8]` (solid with zero dither in `[0..0.2]` and `[0.8..1.0]`). Both `fsPrepass` and `fs`/`fsEqual` share the helper so depth-equal stays bit-identical.
5. **Tree 256 m tile streaming pop-in (`packages/render/src/trees/residency.ts`, `pass.ts`, `cull.wgsl`):**
   - Tracked `uploadedAtMs` on newly streamed `PlantTileSlot`s (leaving preloaded and stale-refreshed slots at `0`) and packed a 250 ms smoothstep arrival fade into the reserved `CullTile.slotInfo.w` field. `cull.wgsl` multiplies all band weights by `tileFade`, routing newly arriving Band 0/1 trees cleanly through dither-fade buckets without breaking opaque HSR/Early-Z once settled.
6. **Tree aerial LOD takeoff jump (`packages/render/src/trees/bands.ts`):**
   - Replaced `Math.sqrt(t)` (infinite slope at 25 m AGL) in `altitudeBandFactor` with C1 smoothstep `t * t * (3 - 2 * t)`.

## Verification

- Verified `max-loc` caps on `packages/render/src/groundcover/cell.ts` and `packages/render/src/trees/residency.ts`.
- Added unit tests for groundcover speed taper (`cell.test.ts`), C1 `altitudeBandFactor` (`bands.test.ts`), and streamed tile `uploadedAtMs` tracking (`residency.test.ts`).
- Full `pnpm check` result recorded on the PR.
