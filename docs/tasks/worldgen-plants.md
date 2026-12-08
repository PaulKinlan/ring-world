---
id: worldgen-plants
title: "Place plants from a seeded density field"
milestone: M1.5
wave: 4
package: packages/worldgen
owns:
  - packages/worldgen/src/life/placement/**
  - packages/worldgen/src/index.ts   # export lines for this task only
depends_on: [contract-plants, content-plant-species, worldgen-terrain]
critical_path: false
size: M
design: [12-living-world.md, 03-procedural-generation.md]
---

## Goal

Decide where every tree stands, as a pure function of the ring, so two players at the
same address see the same forest and it does not move as they walk towards it.

## Consumes

`RingContext`, `heightAt`, `sampleCoarse` and the province table from
`worldgen-terrain`; `PlantTile`, `PLANT_TILE_LEVEL`, `PLANT_FIELD`, `PlantJob` from
`core`; `plantSpecies`, `plantSpeciesFor` from `content`; `rng`, `noise`.

## Produces

- `plantCover(ctx, ts0, s, u): number` in `life/placement/density.ts`: total tree
  cover 0..1 at a point, from province style, material, slope, altitude, distance to
  water and a low-frequency seeded noise that makes clearings and forest edges.
- `speciesDensity(ctx, speciesIndex, ts0, s, u): number`: trees per square metre for
  one species (its `densityPerHa`, its limits, its `clumping` as a second noise).
- `placePlants(ctx, key: TileKey): PlantTile`: for a 256 m tile, a jittered grid of
  candidate cells (4 m cells; cell hash from `hash2(seed32, cellS, cellU)`, with a seed derived per species) accepted
  against `speciesDensity`; height from `heightAt`; yaw, scale, variant and tint from
  further hashes. Candidates belong to the tile that contains their cell origin, so
  tile edges have no doubles and no gaps, including across `ts = 0`.
  Output sorted by a per-plant rank hash (see `PlantTile`).
- `life/placement/job.ts`: handles `genPlants`, found by the worker's handler glob
  (`./**/job.ts`, see `worldgen-terrain`); a test starts the worker and checks it
  serves both `genPlants` and, if `worldgen-tree-shapes` has merged, `genTreeMesh`.
- Cap: 4,096 plants per tile; if the field asks for more, keep the lowest ranks.

## Steps

1. Tests first: same inputs give identical bytes; no plant in water, on the
   foundation material or steeper than its species allows; every plant lies inside its
   tile; plants of two neighbouring tiles are never closer than 0.5 m (edge check,
   including the wrap); measured density over a 1 km square is within 10% of
   `speciesDensity` integrated over it; any prefix of the instances is spread evenly
   (compare quadrant counts); golden fingerprints for three tiles per preset.
2. Implement density, then placement, then the job.
3. Bench.

## Definition of done

Tests and goldens pass; one tile places in under 2 ms in a worker (12, performance
table); log file shows a top-down plot of one province's forest.

## Out of scope

Ground cover (drawn on the GPU, `render-ground-cover`); plant cover in the
overview and on the arch (follow-up after M1 review); creatures and ecology.
