---
id: ui-inventory
title: "Dormant Wave M5-B pack slots, weight meter & hand-crafting HUD (?flags=survival)"
milestone: M5
wave: 19
package: packages/ui
owns:
  - packages/ui/src/panels/inventory/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports after field-journal
depends_on:
  - core-contracts
  # Plain-data event mirror of sim-inventory; zero @arcward/sim imports inside Layer 6
critical_path: false
size: M
design:
  - 05-architecture.md
  - 10-digging-and-building.md
  - 27-survival.md
  - 30-accessibility.md
---

## Goal

Build the dormant Wave M5-B **Field Pack & Hand-Crafting** HUD panel (`packages/ui/src/panels/inventory/**`) strictly opt-in behind `?flags=survival` (`OFF` by default, zero default-page DOM, zero `<style>` injection, zero frame cost):

- Compact pack slot grid showing gathered/harvested items (dug volume soil/sand/clay/rock, native flora wood/fibre/food, builders' salvage, crafted parts), stack counts, category tags (`material`, `flora`, `salvage`, `gear`, `consumable`), and item weights.
- Bounded pack weight meter (`usedKg / maxKg`) with non-colour load badges (`OK`, `HEAVY`, `FULL`) and shelter-workstation vs hand-craft context indicator.
- Hand-crafting recipe list showing required ingredients (`have/need`), craftable status, and `Craft` / `Drop` / `Use` actions (`INVENTORY_ACTION_EVENT`).
- Strictly dormant zero-cost (`< 0.01 ms` dormant, `< 0.15 ms` active `measureBudget`), WCAG 2.2 AA (`>= 4.5:1`), `.aw-ui button.aw-inv-*` specificity-safe styling, `0.75–2.0×`, `forced-colors: active`, `aria-live="polite"`, `.aw-clean`, zero `innerHTML`, zero free-text inputs, zero edits to `style.ts` or `mount.browser.test.ts`.
