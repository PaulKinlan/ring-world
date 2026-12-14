---
id: content-survival-items
title: "Survival items and recipes as content files with a schema"
milestone: M5
wave: 47
package: packages/content
owns:
  - docs/tasks/content-survival-items.md
  - packages/content/src/survival-items/**
  - packages/content/src/schemas/survival-item.schema.json
  - packages/content/src/schemas/survival-recipe.schema.json
depends_on: []
critical_path: false
size: S
design: [27-survival.md, 75-survival-mode.md, 10-digging-and-building.md]
---

## Goal

Move item and recipe definitions out of code into content data, one file each (design 27, Inventory), with a schema and loader. Covers the ladder in design 75 section 8: flask, filter canteen, ration, fire kit, lean-to, warm cloak, torch, suit pieces, station repair kit, plus materials (soil, sand, clay, rock, wood, fibre, salvage). Food items are generic kinds that point at edibility parts, not named fruits.

## Consumes

- `load.ts` patterns and `schema-check.ts` in `packages/content`

## Produces

- `packages/content/src/survival-items/items/*.json` and `recipes/*.json`
- `loadSurvivalItems(): { items: readonly SurvivalItemDef[]; recipes: readonly SurvivalRecipeDef[] }`
- Types `SurvivalItemDef { id; kind: 'material' | 'food' | 'water' | 'gear' | 'part'; weightKg; maxStack; ladderStep: 1..6; worn?: boolean }` and `SurvivalRecipeDef { id; needs: { item: string; count: number }[]; at: 'hands' | 'camp' | 'workstation'; makes: string; count: number }`

## Steps

1. Schema tests first, including a bad fixture per rule.
2. Write the files; every recipe input exists; every ladder step has at least one item.

## Definition of done

- `pnpm check` passes; `schema-check` covers the new folders.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- The pack and crafting logic: `sim-survival-ladder` replaces `packages/sim/src/inventory/catalog.ts` contents with this data.
