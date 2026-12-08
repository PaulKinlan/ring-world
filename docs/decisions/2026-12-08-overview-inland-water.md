# The arch in the sky shows inland lakes and great rivers, from every province's network

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, on a decision card (question `docs/questions/2026-12-08-overview-inland-water.md`), option b "Build every network for the arch", against the recommendation to leave them off for now

## Context

The overview map (the arch, design 04 and 35) is made from `sampleCoarse`, which knows the
seas only. Lakes and rivers live in the per-province river networks.

## Decision

Build every province's network for the overview. How it was built so the ground does not wait:

- The overview bands are made and uploaded first, as before (sea only, under the 300 ms budget).
- Then the page (`apps/web/src/integration/worldgen-link.ts`) asks for every province's
  network (`genWaterNetwork`) at a priority below every tile, four at a time, nearest to
  s = 0 first, and stamps each onto the bands (`@arcward/worldgen` `addNetworkToOverview`,
  `applyInlandWater`). Changed bands are uploaded again at most every 2 s, so the arch fills in.
- A texel turns to water when lake cells and river channels (width x cell length) cover at
  least half of it (`OVERVIEW_WATER_COVER`). Ephemeral lakes and rivers are left out.

## Consequences

- Measured in Chromium in the cloud container (about half an M4's speed), one thread: bishop
  300 provinces in 1.1 s, tuned 756 in 3.5 s, small 2,358 in 11.8 s (5 ms each). Estimated
  from samples: great 14,418 in about 30 s, orbital 46,746 in about 190 s. Split over the
  worldgen workers, behind the tiles.
- Small ring: water texels 57,068 to 59,494 of 262,144; bishop 58,248 to 60,774. Rivers show
  only where a texel is no more than a few channel widths across.
- Picture: `packages/worldgen/src/overview/preview/overview-inland-water-bishop.png` (before above, after below).
