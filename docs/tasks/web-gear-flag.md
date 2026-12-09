---
id: web-gear-flag
title: "Lazy ?flags=gear boot bridging sim-gear & ui-gear survey lenses, pressurized rim suits, station repair & shelter beacons"
milestone: M5
wave: 25
package: apps/web
issue: 1472
owns:
  - docs/tasks/web-gear-flag.md
  - docs/log/2026-12-09-web-gear-flag.md
  - apps/web/src/flags/gear.ts
  - apps/web/src/gear/**
depends_on:
  - app-shell
  - sim-gear
  - ui-gear
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 09-parallel-development.md
  - 13-fast-travel.md
  - 27-survival.md
  - 30-accessibility.md
needs_gpu: no
---

## Goal

Wire the lazy `?flags=gear` Wave M5-C Gear Progression & Station Repair web boot in `apps/web/src/flags/gear.ts` and `apps/web/src/gear/**` so bare `/` pays zero bundle bytes when off, while `?flags=gear` bridges `@arcward/sim`'s `sim-gear` (`#1422`) and `@arcward/ui`'s `ui-gear` (`#1439`) with per-ring OPFS/localStorage persistence (`arcward.gear.v1.<ringKey>`), `Shift+G` visibility toggling, beacon deployment at the player's current pose, suit life-support telemetry, and light/transit relay repair actions.

## Consumes

- From `@arcward/sim` (`#1422`): `createWorld`, `setGearEnabled`, `getGearState`, `getGearHudDetail`, `unlockSurveyLens`, `selectSurveyLens`, `unlockSuitGear`, `equipSuitGear`, `deployShelterBeacon`, `activateShelterBeacon`, `repairTransitRelayWithGear`, `repairArtificialLightRelay`, `exportGearSnapshot`, `importGearSnapshot`, `addPackItem`, `GEAR_HUD_EVENT`, `GEAR_READY_EVENT`, `GEAR_ACTION_EVENT`, `GEAR_SNAPSHOT_VERSION`, `MAX_DEPLOYED_BEACONS`.
- From `@arcward/ui` (`#1439`): `mountGearPanel`, `GEAR_HUD_EVENT`, `GEAR_READY_EVENT`, `GEAR_ACTION_EVENT`.
- From `@arcward/obs`: `obs.event`.
- From `apps/web`: `App`, `AppRingUpdate`, `FeatureFlag`, `keyboard-guards.ts`.

## Produces

- `apps/web/src/flags/gear.ts`: lazy auto-discovered `FeatureFlag` (`name: 'gear'`, `task: 'web-gear-flag'`) dynamically importing `../gear/index.ts` inside `apply(app)`.
- `apps/web/src/gear/storage.ts`: deterministic per-ring snapshot validation (`normalizeGearSnapshot`), synchronous `localStorage` read/write, and async OPFS mirror under `arcward.gear.v1.<ringKey>`.
- `apps/web/src/gear/bridge.ts` & `apps/web/src/gear/index.ts`: `startGearBridge(app, opts)` + `shouldIgnoreGearHotkey` (`Shift+G`) orchestrating `sim-gear` world state, `ui-gear` event replay (`GEAR_READY_EVENT`, `GEAR_HUD_EVENT`, `GEAR_ACTION_EVENT`), `app.onRingChange`, persistence, and clean `stop()`.
- `apps/web/src/gear/gear.test.ts` & `apps/web/src/gear/gear.browser.test.ts`: Node unit/budget checks (`measureBudget`) and real Chromium `mountGearPanel` + `startGearBridge` end-to-end verification.

## Out of scope

- Zero edits to `apps/web/src/workers/render.ts`, `apps/web/src/flags/survival.ts`, `apps/web/src/app.ts`, `packages/core`, `packages/ui/src/style.ts`, or `pnpm-lock.yaml`.
