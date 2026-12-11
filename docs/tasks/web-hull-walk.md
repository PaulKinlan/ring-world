---
id: web-hull-walk
title: "Through the hatch and back, with the comfort settings"
milestone: ideas
wave: 30
package: apps/web
owns:
  - apps/web/src/hull-walk/**
depends_on: [sim-hull-walk, render-hull]
critical_path: false
size: S
design: [60-the-hull-walk.md]
---

## Goal

With `?flags=hull-walk`, the player can cycle through a hatch, walk the hull, fall and be returned, with comfort settings respected.

Idea G10 (The hull walk). Flag-only (`?flags=hull-walk`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The hull-walk messages and `HullPass`; the accessibility settings.

## Produces

- The hatch cycle sequence; a tether indicator; the comfort grid and horizon.
- Flag file `apps/web/src/flags/web-hull-walk.ts` registering `hull-walk`.

## Steps

1. Tests first: reduced motion shortens the fall and removes camera roll.
2. Build and check on the preview URL.

## Definition of done

Tests pass; a hatch-to-fall-to-return walk-through is in the log.

## Out of scope

Leaving for other rings (M6).
