---
id: sim-gear
title: "Opt-in M5-C survey lenses, pressurized rim suits, station/light relay repair, and shelter beacons (#1422)"
milestone: M5
wave: 23
package: packages/sim
owns:
  - docs/tasks/sim-gear.md
  - packages/sim/src/gear/**
  - packages/sim/src/index.ts        # additive re-exports strictly between ./fly/ and ./inventory/
depends_on: []
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 13-fast-travel.md
  - 20-core-loop.md
  - 27-survival.md
---

## Goal

Add the opt-in **Wave M5-C Gear Progression & Station Repair** system (`?flags=survival`)
behind `GEAR_FLAG = 'survival'` (`order: 232`, strictly inert and zero-alloc when disabled) so
Explore mode stays untouched while survival explorers unlock specialized survey lenses,
pressurized climbing/rim suits feeding `sim-survival`'s `pressurized` state, repair broken
transit stations and artificial-light relays, and deploy bounded shelter respawn beacons.

## Contract (`packages/sim/src/gear/**`, exported via `@arcward/sim`)

- Flag & UI bridge constants (`packages/sim/src/gear/types.ts`):
  - `GEAR_FLAG = 'survival'`
  - `GEAR_SYSTEM_ORDER = 232`
  - `BUDGET_GEAR_TICK_MS = 0.15`
  - `GEAR_HUD_EVENT = 'arcward:gear'`
  - `GEAR_READY_EVENT = 'arcward:gear-ready'`
  - `GEAR_ACTION_EVENT = 'arcward:gear-action'`
  - `GEAR_ACTIONS = ['unlock-lens', 'select-lens', 'equip-suit', 'deploy-beacon', 'activate-beacon', 'repair-station', 'repair-light-relay']`
- Catalog (`packages/sim/src/gear/catalog.ts`):
  - `SURVEY_LENS_CATALOG`: `'standard' | 'long-range' | 'script-decoder' | 'thermal-scanner'`
  - `SUIT_GEAR_CATALOG`: `'none' | 'climbing-rig' | 'pressurized-rim-suit'`
  - Lookup helpers `getSurveyLensSpec`, `getSuitGearSpec`, `computeGearSurveyRangeM`.
- Per-world runtime & progression (`packages/sim/src/gear/system.ts`):
  - `gearEnabled`, `setGearEnabled`, `getGearState`, `getGearHudDetail`
  - `unlockSurveyLens`, `selectSurveyLens`, `unlockAndEquipSuitGear`, `setEquippedSuitGear`
  - `deployShelterBeacon`, `activateShelterBeacon`, `repairTransitRelayWithGear`, `repairArtificialLightRelay`
  - `exportGearSnapshot`, `importGearSnapshot` (`version: 1`)
  - Auto-discovered `system` (`name: 'gear'`, `order: 232`): when enabled with a pressurized suit, feeds `survival.pressurized = true` (protecting against thin-air hypoxia) and regulates warmth when insulated; completely inert when `?flags=survival` is off.

## Budgets & Checks

- `BUDGET_GEAR_TICK_MS = 0.15` ms real CPU budget per tick via `@arcward/perfkit` `measureBudget` (`<= 10x` Rule-9 CI ceiling).
- Zero per-frame heap allocations (`WeakMap<World, GearRuntime>`), zero `Math.random()`, zero `packages/core` edits, zero raw `performance.now()` in `*.test.ts`.
