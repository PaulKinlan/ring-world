---
id: web-world-screen-atlas
title: "The hand-held atlas as the first screen in the world"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/world-screens/atlas/**
  - apps/web/src/world-screens/boot.ts
depends_on: [ui-world-screen-surface, render-world-screens]
critical_path: false
size: M
design: [44-screens-in-the-world.md]
---

## Goal

With `?flags=world-screens`, a key raises a tablet into view that shows the real atlas. It can be pointed at and used, and lowers again.

Idea W4 (Screens in the world). Flag-only (`?flags=world-screens`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`createWorldScreen`, `WorldScreensPass`; the atlas HTML in `apps/web/src/ring-atlas`.

## Produces

- Raise and lower action with a short animation; the tablet is posed relative to the camera.
- The atlas element reused, not copied.
- Flag file `apps/web/src/flags/web-world-screen-atlas.ts` registering `world-screens`.

## Steps

1. Tests first: without platform support the key opens the atlas panel as today; focus returns to the game on lowering.
2. Build, then try on the preview URL with the Chrome feature on.

## Definition of done

Tests pass; screenshots of the tablet in the world and of the fallback are in the log.

## Out of scope

Transit board and cockpit.
