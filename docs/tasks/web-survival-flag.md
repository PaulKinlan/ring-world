---
id: web-survival-flag
title: "Lazy ?flags=survival web boot bridging survival vitals & inventory HUDs (#1379)"
milestone: M5
wave: 20
package: apps/web
owns:
  - docs/tasks/web-survival-flag.md
  - apps/web/src/flags/survival.ts
  - apps/web/src/flags/survival.test.ts
  - apps/web/src/flags/survival.browser.test.ts
  - apps/web/src/survival/**
depends_on: [app-shell]
critical_path: false
size: M
design:
  - 14-threads-and-workers.md
  - 20-core-loop.md
  - 27-survival.md
---

## Goal

Wire an opt-in `?flags=survival` (`SURVIVAL_FLAG`) lazy web boot controller in `apps/web`
that keeps Explore mode (`?flags=survival` off) at zero runtime cost and zero bundle overhead,
and when activated bridges `sim-survival` (`SURVIVAL_HUD_EVENT`, `SURVIVAL_READY_EVENT`,
`SURVIVAL_ACTION_EVENT`) and `sim-inventory` (`INVENTORY_HUD_EVENT`,
`INVENTORY_READY_EVENT`, `INVENTORY_ACTION_EVENT`) with the `@arcward/ui` `ui-survival` and
`ui-inventory` panels, `@arcward/light` exposure, terrain/water proximity, persistent
`localStorage` pack/shelter recovery, and a collision-free visibility toggle (`KeyB`).

## Consumes

- `apps/web`: `App`, `FeatureFlag`, `hasOpenModalDialog`, `isEditableKeyTarget`.
- `@arcward/core`: `deltaPosS`, `floorMod`, `RingPos`, `RingSpec`.
- `@arcward/light`: `createLightSample`, `lightAtInto`.
- `@arcward/sim` (`sim-survival` `#1336`, `sim-inventory` `#1358`: `createSurvivalState`, `stepSurvivalState`, `computeAlertLevel`, `DEFAULT_SURVIVAL_TUNING`, `createInventoryPack`, `grantPackItem`, `consumePackItem`, `craftPackRecipe`, `dropPackSlot`, `syncRecipeStatusList`, `exportInventorySnapshot`, `importInventorySnapshot`, HUD/action event constants).
- `@arcward/ui` (`ui-survival` `#1345`, `ui-inventory` `#1360` DOM event bridges).

## Produces

- Auto-discovered `apps/web/src/flags/survival.ts` (`SURVIVAL_FLAG = 'survival'`).
- Lazy `apps/web/src/survival/boot.ts` (`attachSurvivalBridge`, `SurvivalBridgeController`,
  `SURVIVAL_TOGGLE_KEY = 'KeyB'`, `SURVIVAL_POLL_MS = 500`).

## Steps

1. Write failing flag & integration controller tests (`flags/survival.test.ts`,
   `survival/boot.test.ts`) verifying dormant off-flag behavior, immediate teardown,
   `SURVIVAL_READY_EVENT` / `INVENTORY_READY_EVENT` hydration, interactive action events
   (`drink`, `eat`, `rest-warm`, `respawn`, `craft`, `consume`, `drop-slot`, `clear-overflow`),
   `localStorage` persistence, ring switch updates, and `measureBudget` (`<= 0.40 ms/poll`).
2. Implement `apps/web/src/survival/mirror.ts`, `apps/web/src/survival/boot.ts`, and
   `apps/web/src/flags/survival.ts`.
3. Once `sim-survival` (`#1336`) and `sim-inventory` (`#1358`) land on `main`, swap `mirror.ts`
   over to direct `@arcward/sim` imports, re-verify all checks + Chromium flag smoke, and
   flip Ready.

## Definition of done

- Default load without `?flags=survival` executes zero survival code and imports nothing from
  `apps/web/src/survival/boot.ts`.
- With `?flags=survival`, both `survival` and `inventory` HUDs stay hydrated across actions,
  ring switches, and shelter respawn with `< 0.40 ms/poll` (`10×` Rule-9 ceiling).
- Biome, `tools/check`, `@arcward/web` typecheck/Node/Chromium tests, and `vite build` pass.

## Out of scope

- Sim physics & item recipes (`sim-survival`, `sim-inventory`) and HTML/CSS HUD panels
  (`ui-survival`, `ui-inventory`).
