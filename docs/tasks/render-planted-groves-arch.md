---
id: render-planted-groves-arch
title: "Large groves tint the arch"
milestone: ideas
wave: 28
package: packages/worldgen
owns:
  - packages/worldgen/src/groves/overview.ts
  - packages/worldgen/src/groves/overview.test.ts
depends_on: [worldgen-planted-groves]
critical_path: false
size: S
design: [56-seed-carrying.md]
---

## Goal

A grove big enough to cover an overview texel changes that texel's cover colour, so it can be found on the arch.

Idea G6 (Seed carrying). Flag-only (`?flags=seed-carrying`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The overview plant cover (`worldgen-overview-plants`) and its update path.

## Produces

- `applyGrovesToOverview(overview, plantings, timeS)`: a small patch list, applied without rebuilding the overview.

## Steps

1. Tests first: a small grove changes nothing; a large one changes exactly its texels.
2. Build.

## Definition of done

Tests pass; a before and after arch render is in the log.

## Out of scope

Anything in `packages/render`; if the overview texture upload needs a new entry point, open an issue for its owner.
