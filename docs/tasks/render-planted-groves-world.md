---
id: render-planted-groves-world
title: "Draw planted groves in the world and on the arch"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/groves/**
depends_on: [contract-planted-groves, web-seed-carrying, render-planted-groves-arch]
critical_path: false
size: M
design: [56-seed-carrying.md, 34-rendering-pipeline.md]
---

## Goal

With `?flags=seed-carrying`, the trees of a planted grove stand in the world and a grove
shows on the arch, without rebuilding a plant tile or the overview from scratch. Idea G6
(Seed carrying). Flag-only; it must not displace M3 work
(`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

- `setPlantings` from `contract-planted-groves`.
- `withGrovePlants(ctx, key, tile, plantings, timeS)` and `grovePlants` from
  `@arcward/worldgen` (0.3 ms a tile with 8 groves).
- `groveOverviewPatches`, `applyGrovesToOverview`, `undoGroveOverviewPatches` from
  `@arcward/worldgen`.
- The page side: `apps/web/src/seed-carrying/boot.ts` sends the list after every change and
  about once an hour of ring time.

## Produces

- The render worker keeps the planting list per ring. A `genPlants` result for a tile a
  grove touches is passed through `withGrovePlants` before upload; when the list changes,
  only the tiles a changed grove touches are regenerated.
- The overview texture gets the grove patches as sub-rectangle uploads; removed groves are
  undone the same way.

## Steps

1. Tests first: a planting changes only the tiles within its radius; removing it restores
   the wild tile byte for byte; the overview upload touches only the patched texels.
2. Wire the page: send `setPlantings` from `apps/web/src/seed-carrying/boot.ts` (ask
   `web-seed-carrying`'s owner or add it in this task's pull request, saying so).
3. Check on the page with the panel's look-ahead: the list sent uses the looked-ahead time
   so a grove can be seen grown.

## Definition of done

Tests pass; frame cost unchanged with no plantings; screenshots of a week-old, month-old and
season-old grove in the game are in the log.

## Needs a real GPU

- A grove of 200 trees at 1080p on the reference laptop: frame cost against the same view
  without it.

## Out of scope

Shared plantings (with M4, after #4859). Plants other than trees.
