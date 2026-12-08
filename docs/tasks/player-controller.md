---
id: player-controller
title: "Walk, run and jump with a kinematic capsule"
milestone: M1
wave: 3
package: packages/sim
owns:
  - packages/sim/src/player/**
depends_on: [sim-core]
critical_path: false
size: M
design: [21-player-movement-and-camera.md, 01-physics-and-scale.md]
---

## Goal

The walking controller from 21 (PR 8): a kinematic capsule in the sim worker that
sweeps against the terrain service, with walk 1.4 m/s, run 5 m/s, jump about 1 m at
1 g scaled by `1/g`, a 45° walkable slope limit, and safe placement on arrival.

## Consumes

`Ground` from `core` (the terrain service seam: a flat or analytic stand-in until
`worldgen-terrain` provides `groundFor`); input snapshot; `System` from `sim-core`;
`RingSpec.gravityG`.

## Produces

`player/system.ts` (walk and fly mode switch with the fly system), `player/capsule.ts`
(sweep and slide), `player/place.ts`:
`safePlacement(ground: Ground, target: RingPos, opts: { altM?: number }): RingPos`. If the
link gave `alt=` and the air at that height is clear (above the ground there), the
player arrives there in flight; otherwise on the ground, not under water and not on a
slope too steep to stand on (21, PR 8).

## Steps

1. Tests: golden walk across `s = 0` with no jump in position; slope limit; jump apex
   scales with `1/g` (0.5 g → about 2 m); standing still on a slope does not slide;
   physics in a local frame rebased like the renderer (21 rule 6); arrival with `alt=`
   above ground keeps the height, below ground falls back to the ground.
2. Implement against the stand-in ground, then switch to `groundFor` when it exists
   (in this task if it has merged, else in `m1-integration`).

## Definition of done

Tests pass; controller tick under 0.3 ms; the walk feels right to Paul in the M1 review.

## Out of scope

Mantle, swim, glide, climb (later tasks from 21).
