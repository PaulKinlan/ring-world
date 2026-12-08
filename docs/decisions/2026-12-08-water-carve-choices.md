# Carving the ground to the water: four choices made while building it

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude Code (Opus 5.5), task worldgen-water-carve (#322); for Paul to accept

## Context

Task `worldgen-water-carve` makes the height function agree with the river network (35, WA1).
Some details were not fixed by the design or the task file.

## Decision

1. **The network is grown on the uncarved ground.** `layers.ts` now has
   `evalBaseHeightNormalised` (the old height function) and `evalHeightNormalised` (base plus
   carving). The network (`water/network/tree.ts`) reads the base, so carving never feeds back
   into the network it is carved from. This is a one-line change in `tree.ts`, outside the
   task's own files, made because the task cannot work without it.
2. **Carving applies at every tile level.** A coarse tile is carved like a fine one, so
   levels agree within the omitted-octave bound and rivers do not pop in. The cost: a coarse
   tile builds the networks of every province it covers (25 to 95 ms each, cached). Issue
   #370 covers the one place this blocks the main thread.
3. **Gullies are dry.** The small streams drawn by formula inside a lattice cell follow the
   fine terrain, which the network does not see, so water in them could run uphill. They are
   carved (up to 0.8 m deep, tile levels 0 to 2 only) but `waterAt` says none there; the
   network's own stream channels carry water.
4. **Combining overlapping valleys:** ground = base − deepest cut + highest raise, where a
   raise (a bank, a lake shore) is damped inside any other channel. Channels stay open where
   valleys overlap and a bank never dams another river. Every term has slope at most 1 in the
   base height, so tile seams match and coarse levels stay within the bound.

## Consequences

- Goldens for terrain changed (generator `1-dev`, decision `2026-12-08-generator-version-dev`).
- Rivers drawn as straight segments between lattice cell centres, with a polynomial meander:
  creases can show where a segment ends. A smoother curve through the nodes is a later step.
- The overview's water mask is unchanged until Paul answers
  `docs/questions/2026-12-08-overview-inland-water.md`.
