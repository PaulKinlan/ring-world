---
id: sim-inventory
title: "Opt-in M5 pack, dug-ground/flora/salvage yields, and hand/shelter crafting behind ?flags=survival (#1349)"
milestone: M5
wave: 19
package: packages/sim
owns:
  - docs/tasks/sim-inventory.md
  - packages/sim/src/inventory/**
  - packages/sim/src/index.ts        # additive re-exports strictly between ./fly/ and ./journal/
depends_on: []
critical_path: false
size: M
design:
  - 10-digging-and-building.md
  - 27-survival.md
  - 2026-12-09-future-milestones.md
---

## Goal

Add the opt-in **Wave M5-B Inventory, Harvesting, Salvage & Crafting system** (`?flags=survival`)
per `docs/design/10-digging-and-building.md`, `27-survival.md`, and
`docs/plan/2026-12-09-future-milestones.md` Section 5. Strictly dormant (`active === false`,
zero per-tick work) unless `?flags=survival` or explicit activation is enabled.

## Contract (`packages/sim/src/inventory/**`, exported via `@arcward/sim`)

- Flag & UI bridge constants (`packages/sim/src/inventory/types.ts`, root barrel exports `INVENTORY_FLAG`):
  - `INVENTORY_FLAG = 'survival'` (`SIM_SURVIVAL_FLAG = 'survival'`)
  - `INVENTORY_HUD_EVENT = 'arcward:inventory'`
  - `INVENTORY_READY_EVENT = 'arcward:inventory-ready'`
  - `INVENTORY_ACTION_EVENT = 'arcward:inventory-action'`
  - `INVENTORY_ACTIONS = ['craft', 'consume', 'drop-slot', 'clear-overflow']`
- Bounds & Budgets:
  - `DEFAULT_MAX_INVENTORY_SLOTS = 16`
  - `DEFAULT_MAX_INVENTORY_WEIGHT_KG = 36`
  - `BUDGET_INVENTORY_TICK_MS = 0.15` ms real CPU budget per tick via `@arcward/perfkit`
    `measureBudget` (`<= 10×` Rule-9 CI ceiling).
- Snapshot & Payload Shapes (`InventoryItemKind`, `InventoryItemDef`, `InventorySlot`,
  `InventoryRecipeDef`, `InventoryRecipeStatus`, `InventoryActionDetail`, `InventoryHudDetail`):
  - `InventoryItemKind = 'terrain' | 'flora' | 'salvage' | 'gear' | 'ration'`
  - `InventorySlot = { itemId: string; label: string; kind: InventoryItemKind; count: number; maxStack: number; unitWeightKg: number; totalWeightKg: number }`
  - `InventoryRecipeStatus = { id: string; label: string; station: 'hand' | 'shelter'; inputs: readonly { itemId: string; count: number }[]; outputItemId: string; outputLabel: string; outputCount: number; craftable: boolean }`
  - `InventoryHudDetail = { active: boolean; visible?: boolean; maxSlots: number; usedSlots: number; weightKg: number; maxWeightKg: number; overloaded: boolean; sheltered: boolean; slots: readonly InventorySlot[]; recipes: readonly InventoryRecipeStatus[]; harvestedCount: number; craftedCount: number; salvagedCount: number; dropOnDeathPolicy: 'drop-shelter' }`
- Foundation rule (`27-survival.md` / `10-digging-and-building.md`):
  - Dug `foundation` yields `0` items (`reason: 'foundation-unbreakable'`), while `soil`, `sand`,
    `clay`, `stone`, and `basalt` map deterministically to stackable terrain resources.
- Atomic crafting & consumption:
  - Hand recipes work anywhere; shelter recipes require `sheltered` proximity.
  - Consumption cleanly restores hydration/nutrition/warmth when `survival` is enabled, or works
    with explicit custom state hooks in tests without touching Explore mode.
  - Note: in tests, integrate cleanly without hard dependency on open `#1336` PR so `#1349` merges
    100% independently of `#1336`!
