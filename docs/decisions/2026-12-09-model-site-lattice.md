# Model sites come from a fixed 2 km lattice, one settlement per cell at most

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul, accepted as built (decision card, 2026-12-09 12:13 UTC); proposed by Claude Code (Opus 5.5), task worldgen-model-sites (#1110)

## Context

`modelSitesFor(ctx, key)` must put the same ruin in the same place for everyone, agree across
tile borders, stay sparse, and be denser on failing and wrecked rings' old settlement belts.
Nothing yet said how big the deciding lattice is, how dense each condition is, or what an
"old settlement belt" is.

## Decision

1. **Lattice.** Placement cells of 2,048 m (a level-5 tile), aligned to s = 0 and u = 0. A
   cell holds at most one cluster, which never leaves the cell. Every site is a function of
   (cell, index in cluster) under a seed derived from the ring seed (`model-sites`). A tile
   of level 0 to 7 keeps the sites inside it, so tiles always agree.
2. **Clusters.** An anchor (station or ruin) at the centre and up to 7 more sites (ruins on
   the settlement's grid, a quarter turn apart; props at any yaw) within 80 to 320 m, at
   least 24 m apart. Layout is fixed before terrain is read; terrain only removes sites.
3. **Terrain.** A site is dropped if any of a 4 m cross footprint is in water or below the
   sea, past the rim, or steeper than 25 degrees.
4. **Density by condition** (chance a cell holds a cluster / belt multiplier / most sites /
   station chance): pristine 0.03 / 1.5 / 3 / 0.6; weathered 0.06 / 2 / 5 / 0.45; failing
   0.1 / 6 / 7 / 0.3; wrecked 0.12 / 7 / 8 / 0.15. Each province multiplies the chance by
   0.5 to 1.5 (some were more settled), and it fades to 0 toward the rim walls.
5. **Settlement belts** are smooth value noise along the ring on a 65,536 m lattice,
   thresholded so about a quarter of the ring is belt. They do not depend on u.

## Consequences

- Placement can be asked at any tile level up to 7 at no extra cost per site; the worker is
  expected to ask at level 2 (256 m), like plants.
- The numbers in 4 are a first tuning, all in `MODEL_SITE_RULES`; changing them changes
  where ruins stand on every ring, so after launch they would need the generator version.
- Ground is not flattened under sites (out of scope); the 25 degree limit keeps the error small.
