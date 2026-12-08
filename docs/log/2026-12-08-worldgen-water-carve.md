# 2026-12-08 worldgen-water-carve (#322)

Tool: Claude Code (Opus 5.5), Claude project thread "Carve rivers and lakes into terrain".
PR #359.

## What I did

- `packages/worldgen/src/water/carve/`:
  - `prepare.ts`: turns one province's network into carve data: a segment per channel cell
    (to the downstream cell's centre, or the border crossing), the lake outlet channels, the
    inflow crossings; surfaces made non-increasing along the tree (float32 levels can round a
    hair above the float64 crossing that feeds them); a per-cell bucket grid of the segments
    that can reach each cell; the lakes on the lattice; a flow direction per cell for gullies.
    Cached per ring (48 provinces, most recently used).
  - `valley.ts`: the carve. Each nearby segment and lake proposes a carved height (channel,
    banks, valley floor, blend back; lake bed, shore, blend back); they combine as base minus
    the deepest cut plus the highest raise, damped inside other channels. Single places use
    a cache of the last 64 m block; tiles gather once per tile. Both read only the sample's
    own lattice cell bucket, in index order, so they agree bit for bit.
  - `streams.ts`: dry gullies by formula (0.8 m deep, 160 m apart, meandering, intermittent,
    fading at cell edges), fine tile levels only.
- `terrain/layers.ts`: `evalBaseHeightNormalised` (the old function) and
  `evalHeightNormalised` (carved); `groundAndWaterAt`; `classifyMaterial` takes the local water
  surface; `omittedOctaveBound` adds the gully depth across the gully level cut.
- `terrain/tile.ts`: carved heights; `waterSurface`, `waterFlow`, `waterKind` filled (left out
  on dry tiles); water material from the local surface.
- `water/water-at.ts`: `createWater(ctx)`, exported from the package beside `groundFor`.
- `water/network/tree.ts`: one line, reads the uncarved height (decision record below).
- Goldens: `golden/1-dev/terrain.json` regenerated with `pnpm golden:update`; 36 of 100 tiles
  changed (those within reach of a river, lake or gully). Generator is `1-dev`, so goldens may change.

## Checked

- Tests (`src/water/carve/carve.test.ts`): 1,000 river paths, surface never rises downstream,
  every non-dry centre-line sample wet (50,418 of 50,418); banks dry and above the water; lake
  floors below the level and `waterAt` says lake; ground unchanged to the last bit away from
  water; the gather finds the owning province and neighbours within the radius; tile water
  arrays and heights agree with `waterAt` / `heightAt` at every sample.
- Seam suite unchanged and passing (Node and Chromium); all worldgen tests, `pnpm check`.
- Pictures: `src/water/carve/preview/*.png` (before | after) of three places, by
  `CARVE_PNG_DIR=... pnpm vitest run --project node src/water/carve/picture.test.ts`.

## Measured (Chromium, this cloud container; slower than Paul's M4 by about 2x)

| | before | after | budget |
| --- | --- | --- | --- |
| `waterAt` on a river | - | 0.81 to 0.93 us | 2 us |
| L0 tile on a river (small / bishop / great) | 3.4 ms (any L0 tile, main) | 4.7 / 6.7 / 4.3 ms | 4 ms |
| L0 tile, perf test places (great / orbital / small / tuned) | 3.2 / 2.8 / 3.4 / 2.7 ms | 3.7 / 3.5 / 3.7 / 3.3 ms | 4 ms |
| `heightAt`, scattered (perf test) | 0.71 us | 2.85 us | 5 us |
| network + carve data, one province | - | 24 to 94 ms | 50 ms (network) |

Scattered `heightAt` pays for finding the provinces near each new 64 m block; queries that
stay in a block (a walking player) cost base + about 0.5 us.

## Left open

- Overview water mask: unchanged; question `docs/questions/2026-12-08-overview-inland-water.md`.
- #370: the start-view search on the main thread now builds networks (long tasks).
- #371: a river's dry flag can flip at a province border (network).
- Creases where a meandering segment meets the round cap at its end; straight segments between
  lattice centres on large rings (#340).
- Proposed decision `2026-12-08-water-carve-choices`.
