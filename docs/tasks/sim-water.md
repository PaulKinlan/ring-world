---
id: sim-water
title: "The player in water: wading, swimming, and water in the survey readout"
milestone: M1.5
wave: 8
package: packages/sim
owns:
  - packages/sim/src/water/**
  - packages/sim/src/player/**          # the water hook in the controller only
  - packages/sim/src/survey/**          # the water kind in the survey result only
depends_on: [worldgen-water-carve, player-controller, survey-pointer]
critical_path: false
size: M
design: [35-water.md, 21-player-movement-and-camera.md]
---

## Goal

Water is something you are in, not a blue floor: you wade, then swim, and a river
carries you.

## Consumes

`Water` from `contract-water` (the instance the worldgen worker serves), the capsule
controller and its `Ground` seam, the survey ray.

## Produces

- `water/system.ts` (a sim system, order between clock and player): samples `waterAt`
  at the player each tick and stores a `WaterState` component (kind, depth at the
  feet, flow).
- Controller: depth under 0.4 m walks as now; up to 1.4 m wades (speed scaled down
  with depth); deeper swims (buoyant at the surface, Space rises, C dives, no fall
  damage into water). Flow velocity is added to the player's velocity when wading or
  swimming. Fly mode ignores water.
- Survey: the readout says "Water (river)", "Water (lake)" or "Water (sea)" with depth
  at that point, via the existing survey result (one optional field; if that field
  needs a `core` type change, ask the planning agent on the coordination issue).
- Obs: a `sim.water` count of ticks spent swimming, for the bench scenes.

## Steps

1. Tests on `stepWorld` with a fake `Water`: wade speed, the swim transition both
   ways, being carried downstream at the flow speed, no change in fly mode.
2. Switch on in the game behind `?flags=sim-water`, check on the preview, then on by
   default in a second small pull request.

## Definition of done

Tests pass; a 20 s capture of walking into a river and being carried; sim tick time
unchanged within noise.

## Out of scope

Breath, drowning and cold (survival, 27); boats; under-water view (`render-water`).
