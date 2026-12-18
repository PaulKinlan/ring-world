---
id: content-building-parts-expansion
title: "Grow the building part catalogue to about 20 kinds"
milestone: sidekick-build
wave: 57
package: packages/sim
owns:
  - packages/sim/src/building/catalog.ts
  - packages/sim/src/building/types.ts
  - packages/render/src/building/**
depends_on: []
critical_path: false
size: L
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Builds need more than 5 part kinds to be fun and to look right at our visual bar.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

About 15 new kinds (floor, stair, door frame, window wall, arch, post, fence, railing, bridge deck, lamp, roof ridge, ramp, column, platform, canopy) with specs, kind ids appended (never renumbered), 2 to 4 material variants each, and render models through the model pipeline.

## Steps

1. Append kinds; existing ids and saved worlds keep working (test an old snapshot).
2. Each part meets the visual bar; screenshots in the log.
3. Render through the existing building instance buffer; no new pass; record frame cost with 512 parts.

## Definition of done

New parts placeable by hand with `?flags=building`, old worlds load unchanged.

## Out of scope

Sidekick behaviour.
