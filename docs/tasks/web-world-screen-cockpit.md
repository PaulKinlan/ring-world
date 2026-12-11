---
id: web-world-screen-cockpit
title: "A cockpit panel in craft"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/world-screens/cockpit/**
depends_on: [web-world-screen-atlas]
critical_path: false
size: S
design: [44-screens-in-the-world.md]
---

## Goal

In the Flycycle and the Ship, speed, height, heading and the next waypoint are shown on a panel that is part of the craft.

Idea W4 (Screens in the world). Flag-only (`?flags=world-screens`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Craft state from `apps/web/src/craft` and `flight-deck`; `createWorldScreen`.

## Produces

- A panel element fed from craft state at 10 Hz; placement per craft.
- The existing HUD readouts stay available as the fallback.

## Steps

1. Tests first: values match the HUD's; leaving the craft removes the screen.
2. Build and check on the preview URL.

## Definition of done

Tests pass; screenshots from both craft are in the log.

## Out of scope

New craft instruments.
