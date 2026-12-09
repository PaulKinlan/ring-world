---
id: web-building-flag
title: "Lazy ?flags=building modular shelter snap-grid, render buffer & storage bridge"
milestone: M4
wave: 20
package: apps/web
owns:
  - apps/web/src/flags/building.ts
  - apps/web/src/flags/building.test.ts
  - apps/web/src/building/**
depends_on:
  - app-shell
  - ringspec
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 10-digging-and-building.md
  - 20-core-loop.md
  - 30-accessibility.md
---

## Goal

Wire the Wave M4-C lazy feature flag (`?flags=building`) inside `apps/web/src/flags/building.ts` and `apps/web/src/building/**` so players visiting any ring with `?flags=building` can snap-place modular structural parts (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`), evaluate enclosed shelter state matching `sim-building` (`#1370`), pack a fixed-capacity zero-allocation SoA `BuildingPartInstanceBuffer` for `render-building` (`#1366`), persist structures privately per ring (`localStorage` + safe memory store), and swap cleanly on `app.onRingChange` — with `0` default-bundle bytes and `0` impact when `?flags=building` is inactive.

## Consumes

- From `@arcward/core` (existing, zero changes): `deltaPosS`, `floorMod`, `fromAbsS`, `RingPos`, `RingSpec`, `TILE_BASE_M`.
- From `@arcward/ringspec` (existing): `ringKey`.
- From `@arcward/obs` (existing): `obs.event` (low-frequency build/shelter transition events only; never per-tick or raw coordinates).
- From `@arcward/sim` (`#1370` `sim-building`): `BUILDING_FLAG`, `BUILDING_GRID_M`, `BUILDING_MAX_PARTS`, `BUILDING_PART_KIND_ID`, `BUILDING_PART_KINDS`, `BUILDING_SHELTER_RADIUS_M`, `BUILDING_STEP_H_M`, `BuildingPartInstanceBuffer`, `BuildingPartKind`, `BuildingPartRecord`, `BuildingShelterEvaluation`, `BuildingStateSnapshot`, `createBuildingInstanceBuffer`, `snapBuildingGridPos`.
- From `@arcward/ui` (`#1383` `ui-building`): `BUILDING_ACTION_EVENT`, `BUILDING_HUD_EVENT`, `BUILDING_READY_EVENT`, `BuildingActionDetail`, `BuildingHudDetail`, `normalizeBuildingYawDeg`.
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

- `apps/web/src/flags/building.ts`: auto-discovered `FeatureFlag` (`BUILDING_FLAG = 'building'`, `task: 'web-building-flag'`) dynamically importing `../building/boot.ts` strictly inside `apply(app)` when `app.spec` is present.
- `apps/web/src/building/types.ts`: `BUILDING_PART_KINDS`, `BUILDING_PART_KIND_ID`, `BUILDING_MAX_PARTS = 512`, `BUILDING_GRID_M = 2.0`, `BUILDING_STEP_H_M = 1.5`, `BuildingPartInstanceBuffer`, `BuildingStateSnapshot`, `BUILDING_HUD_EVENT`, `BUILDING_READY_EVENT`, `BUILDING_ACTION_EVENT`, `BUILDING_RENDER_EVENT`.
- `apps/web/src/building/store.ts`: fail-safe per-ring persistent building store (`createBrowserBuildingStore`, `createMemoryBuildingStore`, `sanitizeBuildingRecord`).
- `apps/web/src/building/boot.ts`: `attachBuildingBridge(app, opts)`, `snapBuildingPos`, `packBuildingBufferInto`, and `shouldIgnoreBuildingHotkey` (`Shift+B`, avoiding `KeyB` collision and guarding inputs, `dialog[open]`, and `.aw-clean`).

## Steps

1. Write unit & performance tests first (`apps/web/src/flags/building.test.ts` and `apps/web/src/building/boot.test.ts`):
   - Flag registration & dormant/early-teardown safety when `app.spec` is undefined or cleaned up immediately.
   - `2.0 m` / `1.5 m` seam-safe `s = 0` snap-grid placement, part rotation (`yawRad`), `512`-part cap, enclosed-shelter detection (wall + roof + beacon grouping), and SoA `BuildingPartInstanceBuffer` packing matching `#1370`.
   - Store persistence & `app.onRingChange` ring isolation.
   - `Shift+B` hotkey guard (`shouldIgnoreBuildingHotkey`) rejecting unshifted `KeyB`, modifiers, inputs, open dialogs, and `.aw-clean`.
   - `measureBudget` CPU check (`packNow()` `< 0.25 ms` real / `< 2.5 ms` CI 10x cap).
2. Implement `apps/web/src/building/{types,store,boot}.ts` and `apps/web/src/flags/building.ts`.
3. Verify `node tools/check/src/cli.ts`, `@arcward/web` `typecheck`, `lint`, Node test suite, and Vite production build.

## Definition of done

- `node tools/check/src/cli.ts`, `biome check`, `@arcward/web` `typecheck`, `lint`, and all Node tests pass.
- Production Vite bundle splits `building/boot` cleanly into its own lazy async chunk (`0` bytes in default page entry).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/style.ts`, or `apps/web/src/app.ts`.
- Logged in `docs/log/2026-12-09-web-building-flag.md`.

## Out of scope

- `@arcward/sim` authoritative collision/slope sim pass (`#1370` `sim-building`).
- `@arcward/render` GPU weathered building mesh instancing (`#1366` `render-building`).
- `@arcward/ui` modular building palette panel (`ui-building`).
