---
id: worldgen-hull
title: "Hatches in the undercroft and the generated underside of the ring"
milestone: ideas
wave: 30
package: packages/worldgen
owns:
  - packages/worldgen/src/hull/**
depends_on: []
critical_path: false
size: M
design: [60-the-hull-walk.md]
---

## Goal

Each ring has a sparse set of hatches reachable from its undercroft, and a deterministic hull surface outside them with ribs, plates, scars and radiators.

Idea G10 (The hull walk). Flag-only (`?flags=hull-walk`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Cave and undercroft generation (`worldgen-caves`), the foundation datum, `@arcward/rng`.

## Produces

- `hullHatches(ctx, sector)` and `hullSurface(ctx, pos, detail)`: height and material of the underside; notable hull features for the survey.

## Steps

1. Tests first: determinism; every hatch connects to an undercroft chamber; the hull tiles without seams.
2. Build; workbench page.

## Definition of done

Tests pass; workbench screenshots in the log.

## Out of scope

Movement; drawing.
