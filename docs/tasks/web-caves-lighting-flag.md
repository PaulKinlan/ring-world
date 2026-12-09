---
id: web-caves-lighting-flag
title: "Lazy ?flags=caves-lighting web probe, skylight shafts & suit headlamp bridge"
milestone: M3
wave: 23
package: apps/web
owns:
  - docs/tasks/web-caves-lighting-flag.md
  - apps/web/src/caves-lighting/**
  - apps/web/src/flags/caves-lighting.ts
  - apps/web/src/workers/render.ts          # minimal attachCavesLightingRenderBridge hook (after #1378)
  - docs/log/2026-12-09-web-caves-lighting-flag.md
depends_on:
  - app-shell
  - worldgen-caves
critical_path: false
size: M
design:
  - 05-architecture.md
  - 16-caves-and-underground.md
  - 30-accessibility.md
---

## Goal

Complete Wave M3-D (`?flags=caves-lighting`) end-to-end in `@arcward/web` by connecting live `@arcward/worldgen` cave entrances/starwells and SDF probing (`worldgen-caves`, `#1268` merged) to `CavesLightingPass` (`#1312`), strictly off by default (`0` bundle/DOM/CPU/GPU overhead without `?flags=caves-lighting`):

- Streams up to `8` nearest `sinkhole` / `mouth` / `starwell` entrances (`caveEntrancesNear`, cached with `120 m` move hysteresis) as `CaveShaftInput` descriptors.
- Probes live surface ground height (`heightAt`) and `caveSampleInto` skylight factor around the viewer to supply accurate `(surfaceHeightM, enclosure)` context.
- Provides a collision-free `Shift+C` suit-headlamp toggle (respecting `isEditableKeyTarget`, `hasOpenModalDialog`, `.aw-clean`, modifiers, and repeat), automatic underground activation when un-overridden, optional placed crystal-lamp point lights (`<= 4`), `onRingChange` cache/light reset, and dedicated `MessagePort` delivery into `CavesLightingPass`.

## Consumes

- `caveEntrancesNear`, `caveSampleInto`, `createCaveSample`, `heightAt`, `ringContext` from `@arcward/worldgen`.
- `CavesLightingPass` setter surface (`setCaveContext`, `setShafts`, `setPointLights`, `setSuitHeadlamp`) from `render-caves-lighting` (`#1312`).
- `App`, `AppRingUpdate` from `apps/web/src/app.ts` and shared DOM guards from `apps/web/src/keyboard-guards.ts`.

## Produces

- `apps/web/src/caves-lighting/render-bridge.ts`: zero-`@arcward/core` `MessagePort` sender & `attachCavesLightingRenderBridge` worker hook calling `setCaveContext`, `setShafts`, `setPointLights`, and `setSuitHeadlamp` with device-recovery replay and ring-switch isolation.
- `apps/web/src/caves-lighting/boot.ts`: `attachCavesLightingBoot(app, opts)` managing `caveEntrancesNear` caching, `caveSampleInto` enclosure probing, guarded `Shift+C` suit-headlamp toggle, `onRingChange` reset, and `stop()` teardown.
- `apps/web/src/caves-lighting/boot.test.ts`: deterministic unit & `measureBudget` (`@arcward/perfkit`) tests (zero raw `performance.now()`).

## Steps

1. Stage `apps/web/src/caves-lighting/{render-bridge,boot,boot.test}.ts` + task/log on a Draft PR without modifying `flags/caves-lighting.ts` or `workers/render.ts` while `PR #1325` and `PR #1378` finish review/CI.
2. Once `PR #1325` (`render-caves-lighting`) and `PR #1378` (`web-transit-flag`) merge onto `main`, add `configure`/`apply` lazy loader in `apps/web/src/flags/caves-lighting.ts` and `attachCavesLightingRenderBridge` in `apps/web/src/workers/render.ts`, verify live bundle/tests, and flip Ready.

## Definition of done

- Above ground away from caves emits clear/dormant state (`enclosure = 0`); descending into caves or near starwells drives accurate shafts, enclosure, and headlamp telemetry over `MessagePort`.
- `Shift+C` toggles suit headlamp cleanly without clobbering crouch (`KeyC`), fly (`KeyF`), flag-hub (`Shift+F`), open modals, typing inputs, or `.aw-clean`.
- `measureBudget` stays well within `<= 0.25 ms` per poll (`10x` CI ceiling `<= 2.5 ms`); `biome`, `vitest`, `tools/check`, `turbo typecheck/lint`, and `@arcward/web build` pass.

## Out of scope

- Terrain/cave SDF volume carving (`worldgen-caves`, `#1268`).
- WebGPU cave lighting shader pass implementation (`render-caves-lighting`, `#1312`).
