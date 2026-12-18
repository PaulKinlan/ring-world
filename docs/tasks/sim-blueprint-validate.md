---
id: sim-blueprint-validate
title: "Blueprint validator and site check"
milestone: sidekick-build
wave: 58
package: packages/sim
owns:
  - packages/sim/src/blueprints/**
depends_on: [contract-sidekick-build]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Every blueprint, from any brain, a script or the library, passes one validator before anything is placed.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

`validateBlueprint(bp)` (kinds, caps, grid, rotation, material ids) and `checkSite(world, bp, anchor, owner)` (reach, protected zones, claims, slope, part budget) returning a reason on failure; `instantiateBlueprint` turning it into building ops in bottom-up order.

## Steps

1. Tests first: caps, unknown kinds, NaN and huge numbers, seam wrap, protected zone, claim.
2. 512-part blueprint validated in under 2 ms (bench).

## Definition of done

Validator and site check used by `sim-sidekick-build` and the capabilities.

## Out of scope

Placing parts over time.
