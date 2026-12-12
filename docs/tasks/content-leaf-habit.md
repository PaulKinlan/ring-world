---
id: content-leaf-habit
title: "Leaf habit and autumn colour for plant species"
milestone: ideas
wave: 28
package: packages/content
owns:
  - packages/content/src/types.ts
  - packages/content/src/life/**
  - packages/content/src/schemas/plant-species.json
depends_on: []
critical_path: false
size: S
design: [62-the-land-through-the-year.md]
---

## Goal

Give each plant species what the season look needs: whether it drops its leaves, and what
colour it turns first. Optional fields, so nothing that reads species today changes.

## Consumes

`PlantSpeciesBase`, `TreeSpecies` and the species data and loader in `packages/content`.

## Produces

- `PlantSpeciesBase.leafHabit?: 'evergreen' | 'deciduous'` (absent counts as evergreen,
  choice SL3).
- `PlantSpeciesBase.autumnColour?: Rgb` (linear; absent means a warm amber, choice SL5).
- `leafHabitOf(species)` and `autumnColourOf(species)` helpers that apply those defaults.
- Values for every tree and ground cover species in the catalogue: broadleaf trees in
  temperate provinces deciduous, conifers and most tropical and arid species evergreen; list
  each choice in a table in the log.

## Steps

1. Tests first: the loader accepts and validates the new fields (bad colour rejected); the
   defaults apply when absent; every species in the catalogue has an explicit habit.
2. Fields, helpers, then the data.

## Definition of done

Tests pass; `pnpm check` passes; no render golden image changes; log with the species table
in `docs/log/`. No visible effect on its own: say so in the log.

## Out of scope

Using the fields in the renderer (`render-trees-seasons`, `render-groundcover-seasons`).
