---
id: web-system-space-flag
title: "Lazy ?flags=system-space boot bridging sim-system-space, render-system-space & ui-universe-chart"
milestone: M6
wave: 22
package: apps/web
owns:
  - docs/tasks/web-system-space-flag.md
  - apps/web/src/flags/system-space*
  - apps/web/src/system-space/**
  - apps/web/src/workers/render.ts
depends_on: [sim-system-space, render-system-space, ui-universe-chart]
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 29-leaving-the-ring.md
  - 30-accessibility.md
---

## Goal

Wire Wave M6-A/B ("Beyond the Ring") cleanly into `@arcward/web` strictly behind `?flags=system-space` (`SYSTEM_SPACE_FLAG = 'system-space'`, zero main-bundle cost and zero CPU/GPU overhead when absent). Bridges `sim-system-space` kinematics, `render-system-space` (`camStarPosM`, `launchArcProgress`, `shadowPhaseRad`, `gateAnglesRad`), and `ui-universe-chart` (`UNIVERSE_CHART_*` events, discovered-universe persistence in private `localStorage`, and collision-free `Shift+U` chart modal toggle).

## Consumes

- From `@arcward/sim`: `sim-system-space` (`#1397` / `PR #1406`).
- From `@arcward/render`: `render-system-space` (`#1394` / `PR #1405`).
- From `@arcward/ui`: `ui-universe-chart` (`#1393` / `PR #1400`).
- From `@arcward/ringspec`: `ringSpecFromName`, `ringKey`.
- From `@arcward/obs`: `obs.event`, `obs.error`.

## Produces

- `apps/web/src/flags/system-space.ts` (`FeatureFlag` dynamically importing `../system-space/boot.ts` only when `?flags=system-space` is active, transferring a dedicated `MessageChannel` port to the render worker).
- `apps/web/src/system-space/{store,boot,render-bridge}.ts` and `attachSystemSpaceRenderBridge` wired into `apps/web/src/workers/render.ts`.

## Budgets

- Steady-state `sampleNow()` polling: `<= 0.10 ms/call` via `@arcward/perfkit` `measureBudget` (`<= 1.0 ms` CI 10x ceiling per Rule 9).
