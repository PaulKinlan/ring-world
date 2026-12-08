# 2026-12-08 worldgen-water-network (#321)

Tool: Claude Code, Claude Opus 5.5 (project thread "Generate river and lake networks").

## What I did

Built the river and lake network per province in `packages/worldgen/src/water/network/`
and the `genWaterNetwork` job handler (`src/water/job.ts`, found by the worker's glob).

- `province.ts`: province ids, sites, neighbours (Gabriel edges of the jittered-grid
  Voronoi), and the ring-scale drainage graph. A province drains into the lower neighbour
  (by coarse height at its site) whose shared border is lowest; sea provinces (site at or
  below sea level) and local minima drain nowhere (seas and closed basins). Rainfall per
  province is a stand-in (issue #339). Rim cascades on rim provinces, by ring condition
  (flowing or dry), 2 to 6 km drops. Crossing discharge accumulates upstream provinces
  without recursion and is memoised per ring.
- `crossings.ts`: one crossing per downstream border, at a point on the shared border
  near the sites' midpoint. Its bed height is the coarse ground there clamped strictly
  between the two provinces' heights (5 % margin), so heights fall along every path with
  only the pair known. Symmetric and bit-identical from both sides (tested).
- `tree.ts`: a lattice over the province (cell size: decision
  `2026-12-08-province-ids-and-water-lattice`), ground from the real terrain's coarse
  octaves plus a little routing noise, then a priority flood from the outlets (outflow
  crossing, sea cells; else the lowest cell, a closed basin). Ties on filled flats break by
  a seeded hash so flats drain in branches, not parallel lines. Inflow crossings are fixed
  sources: their downstream path (whole lakes at once) is capped at the crossing height.
  Discharge = runoff (rain x area x 0.4) plus sources, saturating at 300,000 m³/s. A channel
  needs 8 upstream cells or outside water; stream from 0.1 m³/s, river from 10 m³/s. Width
  4·Q^0.5, depth 0.35·Q^0.4, speed Q/(w·d) clamped 0.2 to 6 m/s. Dry provinces
  (< 350 mm) flag channels fed mostly by their own rain as ephemeral; wet, flat, large
  rivers are flagged braided.
- `lakes.ts`: open lakes are flood depressions at least 5 m deep and 3 cells, at most 6 % of
  the province, the largest by volume (2 + 1 per 1,500 cells); smaller pits become flats.
  Closed basins hold a lake sized so evaporation balances inflow, kept below every inflow;
  salty when the province is dry. Outline polygons along cell edges.
- `features.ts`: waterfalls (drop >= 20 m, slope >= 3 %), rapids (slope >= 0.6 %), one per
  run of steep reaches with the run's drop; falls at inflow crossings that enter below the
  crossing; rim cascades. Top 48 by drop x discharge plus the cascade.
- `pack.ts`: documented little-endian layout, version byte first; `unpackNetwork` checks
  version and length. `network.ts`: in-memory LRU cache (32) keyed by ring key and
  province id; the job transfers a copy.
- `preview.ts` and `preview.test.ts`: PNGs of one showcase province per ring class
  (`WATER_PNG_DIR=... pnpm vitest run --project node src/water/network/preview.test.ts`),
  committed in `src/water/network/preview/`.

## Measurements

Node 22 in this cloud container, warm (ring-scale graph built), `network.test.ts` budget
test, 4 provinces each (after review fixes): bishop 13.6 ms, great 7.2 ms, orbital 7.2 ms, small 24.0 ms,
tuned 18.9 ms per province (budget 50 ms). Cold first province on a ring: up to about 70 ms
(JIT plus building the ring-scale graph upstream). Packed size: about 0.5 MB per province.

## Tests

`network.test.ts`: every cell reaches an outlet with levels never rising; crossings agree
bit for bit from both sides and heights fall along the province graph; dry provinces flag
ephemeral channels and salty closed lakes; features sane; pack round trip; job discovered
and answers with a copy. Golden hashes for three ring names per class in Node
(`golden.test.ts`) and Chromium (`golden.browser.test.ts`, CI only: this container cannot
run browser tests).

## Left open

- #339: no shared climate field; rainfall is a local stand-in.
- #340: orbital, tuned and great ring provinces get coarse cells; walkable-scale rivers
  there need a nested level.
- Province ids should move to core (asked on #114).
- A coastal province can drain to a neighbour whose site sits higher than the border; the
  crossing is clamped up to that neighbour's range, leaving a short reach above the ground
  for the carve task to embank. Rare; worth a look when carving.

## Review fixes (Copilot on PR 336)

- Closed-basin lake sizing no longer rescans the basin per candidate size: prefix maxima and
  a difference array over bad sizes, O(n log n).
- The outflow cell carries the crossing's discharge and is always a channel, so both sides
  size the border channel alike (tested).
- Lakes are 4-connected patches (cells joined only diagonally stay flats), so the outline
  covers every lake cell (tested). Islands are not lake cells; the outline is the outer edge.
- Crossings are found on the floor only; a border that never reaches the floor carries no
  river (tested: |u| <= half width).
- Saturating discharge keeps the share from outside the province.
- Golden hashes regenerated (generator `1-dev`).
