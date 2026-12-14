---
id: sim-survival-ladder
title: "The six-step survival ladder, native food and crafting from content data"
milestone: M5
wave: 49
package: packages/sim
owns:
  - docs/tasks/sim-survival-ladder.md
  - packages/sim/src/survival-ladder/**
  - packages/sim/src/inventory/catalog.ts
  - packages/sim/src/index.ts  # additive re-export only
depends_on: [content-survival-items, worldgen-edible-life, sim-survival-camps]
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 20-core-loop.md, 13-fast-travel.md]
---

## Goal

Move the progression logic out of `apps/web/src/survival/progression.ts` into the sim, as the ladder in design 75 section 8 (arrival, first camp, reading the land, builders' salvage, the network, the edges). Food comes from `edibilityOf` (eating risky food can make you ill, never kills outright). Water from `waterSafetyAt`. Crafting reads `loadSurvivalItems`. Transit stations need a repair kit before first use in survival (S4).

## Consumes

- `loadSurvivalItems`, `edibilityOf`, `edibleNear`, `waterSafetyAt`
- Existing pack (`createInventoryPack`, `grantPackItem`, `craftPackRecipe`)
- Transit relay state in `packages/sim/src/transit/relay`

## Produces

- `ladderStepOf(world): 1..6` and `ladderProgress(world)`
- `eat(world, speciesId)`, `drink(world)` using the safety class
- `catalog.ts` reduced to a thin adapter over content data
- obs event `survival.ladder_step` with step and minutes in survival

## Steps

1. Tests first: each step's unlock condition; eat safe vs risky food; drink salt vs safe water; craft from content recipes.
2. Port the logic, then delete the duplicate in `progression.ts` in `web-survival-start`.

## Definition of done

- `pnpm check` passes.
- Ladder check under 0.02 ms per tick.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Page wiring: `web-survival-start`.
