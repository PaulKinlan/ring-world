---
id: render-hull
title: "Draw the hull and the sky from outside the ring"
milestone: ideas
wave: 30
package: packages/render
owns:
  - packages/render/src/hull/**
depends_on: [worldgen-hull]
critical_path: false
size: M
design: [60-the-hull-walk.md]
---

## Goal

The underside of the ring is drawn as a hard-lit, airless surface with the stars and the far side of the ring behind it.

Idea G10 (The hull walk). Flag-only (`?flags=hull-walk`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`hullSurface`; the system-space sky passes; the terrain tile path where it can be reused.

## Produces

- `HullPass`; budget 2 ms hero GPU for hull and sky together (the ground passes are off out there).

## Steps

1. Tests first: no atmosphere passes run outside; switching inside and out leaves no stale targets.
2. Build; workbench page.

## Definition of done

Tests and budget pass. **Needs a real GPU:** the scale of the hull reads, with no shimmer on the ribs.

## Out of scope

The transition and HUD.
