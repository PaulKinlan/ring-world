# 2026-12-11: worldgen-planted-groves (#4939, idea G6 seed carrying)

Tool: Claude Code (Fable 5.2), thread "Build seed carrying". Task file
`docs/tasks/worldgen-planted-groves.md`, design `docs/design/56-seed-carrying.md`.

## What I did

New folder `packages/worldgen/src/groves/`, exported from the package:

- `groveLineage(ctx, speciesIndex)` / `groveLineages(ctx)`: what a plant species tolerates
  on this ring. A "lineage" here is a plant species from `plantSpecies()` (the index plant
  instances carry), because that is what the placement code and the renderer can draw. Its
  comfort bands for temperature and wetness are measured from the places it grows wild on
  this ring (a 96 x 12 lattice read once per ring: mean plus or minus 1.5 standard
  deviations, at least 4 °C and 0.08 wetness either side). A species with no wild range on
  the ring falls back on its water affinity and a temperate band.
- `groveFit(ctx, lineage, pos)`: `{ score, limitingFactor }`. The lowest factor decides
  (under water, wrong ground, too steep, too low or high, too cold or hot, too dry or wet).
- `groveExtent(planting, fit, timeS)`: `{ radiusM, density, limitRadiusM, ageS, stage }`.
  Area grows steadily; radius reaches `GROVE_MAX_RADIUS_M * score` at 30 days. Below a
  score of 0.25 the planting sprouts in its 8 m seed patch and dies back by 30 days.
- `grovePlants(ctx, plantings, tile, timeS)`: a `PlantTile` in the layout wild plants use.
  Each grove has its own jittered lattice of plant sites anchored on the planting, so a
  plant never moves; the edge reaches a site at a fixed time and the plant there grows from
  a sprout (15% size) to full size over the next 30 days.
- `withGrovePlants(wild, groves)`: lays a grove tile over a wild tile, keeping the rule that
  any prefix is an evenly thinned subset. Returns the wild tile itself when there is no grove.
- `plantingFit(ctx, planting)`: the fit of a record, remembered per ring.
- Workbench `packages/worldgen/workbench/groves.html` (`pnpm wb worldgen`, then
  `/wb/worldgen/groves.html`): plants a grove, scrubs days, shows fit and cost.

## Numbers I chose (design 56 left them open)

| What | Value | Why |
| --- | --- | --- |
| Hard size limit (SC2) | 96 m radius | One full grove is about 2.9 ha and about 200 trees, and fits the budget below |
| Saplings / full grove (SC1) | 7 days / 30 days | The defaults in design 56 |
| A plant reaches full size | 30 days after the edge reaches it | So "a season" is a grove of grown trees |
| Grove density | The species' wild density, held to 60 to 72 trees a hectare | Budget |
| Most grove plants per tile | 208 | Budget |

These are in "As built" in design 56. None commits anything outside this folder.

## Budget: under 0.3 ms a tile with 8 groves touching it

Measured in the Node test (`groves.test.ts`, 8 full-grown groves inside one tile, small ring
`amber-hollow`), three runs in the cloud container: 0.22, 0.26 and 0.26 ms a tile after the
runner factor (0.58 to 0.71 ms raw on a container that measured 2.8 to 3.2 times slower than
the reference loop). 204 plants. The test fails at 3 ms (ten times the budget, rule 9).

What it took, in order:

1. First version sampled the ground for every plant: 965 plants, 2.7 ms raw. A full-detail
   ground sample (`groundAndWaterAt`) costs about 2 µs here and is the whole cost.
2. Capped grove plants per tile (lowest rank kept) and sampled the ground only for those.
3. Found that the terrain code is two to three times slower on scattered points than on
   neighbouring ones (5 µs against 2 µs a sample), so the chosen sites are sampled in rows
   across the tile and then written out in rank order.

So the budget is held by the cap, not by the terrain being cheap. If groves should ever be
denser, the way is a batched height kernel like the one `placePlants` uses.

## Checked

- 16 tests in `packages/worldgen/src/groves/groves.test.ts`: a perfect fit reaches the size
  limit at 30 days and stays; no poorer fit ever does; a failing fit dies back; no planting
  gives empty overlay and the same wild tile object; plants stay in their tile, in the grove,
  on dry ground, and never shrink or vanish as it spreads; result does not depend on the
  order of the records.
- Workbench screenshots (software GPU is not involved: 2D canvas):
  `2026-12-11-worldgen-planted-groves/grove-week.jpg` (34 plants, 46 m),
  `grove-month.jpg` (159 plants, 96 m), `grove-season.jpg` (159 plants, all full size),
  `grove-poor-place-month.jpg` (fit 0.41, too steep, 6 plants in 39 m).

## Left unfinished, and things to know

- Only trees get instances. Ground cover species have a fit but `grovePlants` places nothing
  for them, because `placePlants` does not place ground cover as instances either.
- Grove plants do not check slope or spacing one by one (that would be five ground samples a
  plant), and they are not kept apart from wild trees. The fit of the planting covers slope
  at its centre only.
- In a tile with more grove plants than the cap, a newly sprouted plant with a lower rank
  can replace an older one. It needs about three overlapping full groves in one tile.
- Nothing calls `grovePlants` yet: #4940 (sim), #4941 (arch) and #4942 (page) follow.
- Shared-world plantings are out of scope until #4859 (design 40): records stay local.
