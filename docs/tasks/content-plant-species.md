---
id: content-plant-species
title: "Plant species data for the first prototype"
milestone: M1.5
wave: 2
package: packages/content
owns:
  - packages/content/src/life/**
  - packages/content/src/schemas/plant-species.json
  - packages/content/src/index.ts   # export lines for this task only
  - packages/content/src/types.ts   # the PlantSpecies type only
  - packages/content/README.md      # the plant species section only
depends_on: [content-ring-classes]
critical_path: false
size: S
design: [12-living-world.md, 15-province-themes.md]
---

## Goal

A small hand-written set of tree and ground-cover species, one file each, so the
first prototype has plants to place. The generated tree of life (12) replaces this
set in M3 without changing the shape of the data.

## Consumes

The loader and schema checker in `packages/content/src/load.ts` and
`schema-check.ts`; province style ids from `province-styles/`; material ids.

## Produces

- `life/plant-species/<id>.json`, one species per file, about eight trees and four
  ground covers, with wide ranges of shape and vivid colour (Paul found early
  sketches bland). Fields:
  `id`, `kind: "tree" | "groundcover"`, `provinceStyles: string[]`,
  `materials: string[]` (where it can grow), `slopeMaxDeg`, `altitudeM: [min, max]`,
  `waterAffinity: -1..1`, `densityPerHa`, `clumping: 0..1`,
  `heightM: [min, max]`, `barkColour`, `leafColours: [rgb, rgb]` (tint runs between
  them), and for trees a `shape` block: `trunkTaper`, `branchAngleDeg: [min, max]`,
  `branchesPerNode: [min, max]`, `lengthRatio`, `levels` (2 to 4), `gravitropism`,
  `crown: "round" | "cone" | "umbrella" | "column" | "weeping"`,
  `leaf: "card" | "needle" | "frond"`, `leafSizeM`, `leafDensity`.
- `plantSpecies(): readonly PlantSpecies[]` (stable order: sorted by id) and
  `plantSpeciesFor(provinceStyleId): readonly number[]` (indexes into that list),
  exported from the package entry with the `PlantSpecies` type.

## Steps

1. Tests first: every file passes the schema; ids match file names; every province
   style has at least two tree species and one ground cover; every `materials` and
   `provinceStyles` entry exists; the list order is stable.
2. Write the schema, the files and the two functions.

## Definition of done

Tests pass; the README of the package lists the fields and how to add a species (one
new file, nothing else to edit).

## Out of scope

Generated lineages and species, creatures, strangeness scaling (M3).
