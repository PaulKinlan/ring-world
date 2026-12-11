---
id: sim-hull-walk
title: "Walking the underside: boots, letting go and the tether"
milestone: ideas
wave: 30
package: packages/sim
owns:
  - packages/sim/src/hull-walk/**
depends_on: [worldgen-hull]
critical_path: false
size: M
design: [60-the-hull-walk.md]
---

## Goal

Outside a hatch the player walks on the hull under outward spin gravity, lets go when they exceed what boots can hold, drifts on the correct path and is brought back.

Idea G10 (The hull walk). Flag-only (`?flags=hull-walk`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The player controller, the exact rotating-frame physics, `hullSurface`.

## Produces

- A hull-walk movement mode with hold limits; `released` and `tetherReturn` events; the free path of a released body in the ring's frame.

## Steps

1. Tests first: a released body follows the analytic path; slow walking never releases; the tether always returns to the last hatch.
2. Build.

## Definition of done

Tests pass; sim tick within budget.

## Out of scope

Drawing.
