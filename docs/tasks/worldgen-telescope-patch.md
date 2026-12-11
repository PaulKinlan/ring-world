---
id: worldgen-telescope-patch
title: "A small picture of any place on the ring, from the world function"
milestone: ideas
wave: 28
package: packages/worldgen
owns:
  - packages/worldgen/src/telescope/**
depends_on: []
critical_path: false
size: M
design: [54-the-arch-telescope.md]
---

## Goal

For any ring position and a width in metres, return a small height, cover and water image of that place, generated from the same functions as the ground, fast enough to follow a player's gaze.

Idea G4 (The arch telescope). Flag-only (`?flags=arch-telescope`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`sampleCoarse`, overview data, water and plant cover functions, and weather where available, as merged.

## Produces

- `telescopePatch(ctx, centre, widthM, timeS): TelescopePatch` (128 by 128: height, cover class, water, cloud).
- A worker job for it and a small cache.
- Budget: 6 ms per patch on the worldgen worker.

## Steps

1. Tests first: the patch height matches the terrain function sampled directly at 50 random points; determinism; patches tile without seams.
2. Build; benchmark.

## Definition of done

Tests and budget pass; a workbench page shows patches for five places.

## Out of scope

Drawing it.
