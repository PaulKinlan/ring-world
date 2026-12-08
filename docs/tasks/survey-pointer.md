---
id: survey-pointer
title: "Survey pointer: what is that and how far"
milestone: M1
wave: 4
package: packages/sim
owns:
  - packages/sim/src/survey/**
  - packages/ui/src/panels/survey-readout/**
depends_on: [worldgen-terrain, player-controller, ui-overlay]
critical_path: false
size: S
design: [20-core-loop.md, 01-physics-and-scale.md, 04-rendering.md]
---

## Goal

The first verb of 20 (PR 8): aim at the ground or at the arch and be told what it is
and how far it is. For M1 the answer is the sector name (from `address.encodeSector`),
the material, and the distance.

## Consumes

`raycastGround`, `sampleCoarse` from `worldgen`; `encodeSector` from `address`;
`sectorSizeM` from `ringspec`; input bit `survey`.

## Produces

`survey/system.ts` in sim: on the survey input, cast against the ground up to the tile
range; if it misses, intersect the view ray with the ring cylinder in float64 (same
geometry as `render/sky/geometry.ts`, which it may copy as a pure function into
`core` through a contract PR if both need it) and look up `sampleCoarse` there. Sends a
`survey` message (`{ kind: 'ground' | 'arch' | 'sky', sector, material, distanceM }`) to
main. The readout panel shows it with sensible units (m, km, million km).

## Steps

1. Tests: distance to a point on the arch matches 01's `2 r sin(phi / 2)`; ground hits
   match `raycastGround`; readout formatting.

## Definition of done

Pointing at the arch on each preset gives a distance that matches 01's formula; tests pass.

## Out of scope

Notability, names of landmarks, waypoints, atlas (20, later tasks).
