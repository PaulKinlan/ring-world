---
id: sim-seed-carrying
title: "Gather seeds, carry them, plant them"
milestone: ideas
wave: 28
package: packages/sim
owns:
  - packages/sim/src/seeds/**
depends_on: [worldgen-planted-groves]
critical_path: false
size: M
design: [56-seed-carrying.md]
---

## Goal

The player can take seeds from a mature plant, carry them as inventory, and plant them somewhere else, creating a planting record that persists.

Idea G6 (Seed carrying). Flag-only (`?flags=seed-carrying`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The inventory (`packages/sim/src/inventory`), survey targeting, the local save pattern, `groveFit`.

## Produces

- `gatherSeeds(target)`, `plantSeeds(lineage, pos)`, `plantings()`; limits from design 56.
- A survey readout for a planting: fit, limiting factor, age.

## Steps

1. Tests first: seeds only from mature plants; planting under water or on rock is refused with a reason; records survive reload and replay.
2. Build.

## Definition of done

Tests pass.

## Out of scope

Interface; sharing.
