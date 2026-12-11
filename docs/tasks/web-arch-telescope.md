---
id: web-arch-telescope
title: "Raise the telescope, zoom, read, pin and go"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/arch-telescope/**
depends_on: [render-arch-telescope]
critical_path: false
size: M
design: [54-the-arch-telescope.md]
---

## Goal

With `?flags=arch-telescope`, a key raises the telescope; the wheel or pinch zooms; a readout describes the place; one press pins it; another offers travel where allowed.

Idea G4 (The arch telescope). Flag-only (`?flags=arch-telescope`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The arch lens position maths (`apps/web/src/arch-lens`), the pass, waypoints and quick jump.

## Produces

- The control, readout and pin.
- A test that pins ten places, jumps to each and checks the terrain height at arrival against the patch.
- Flag file `apps/web/src/flags/web-arch-telescope.ts` registering `arch-telescope`.

## Steps

1. Tests first: pointing at open sky gives no place; travel is not offered where the travel rules refuse it.
2. Build and check on the preview URL.

## Definition of done

Tests pass; a pin-and-go walk-through is recorded in the log.

## Out of scope

New travel rules.
