---
id: worldgen-planted-groves
title: "Groves from planting records: fit, growth and placement"
milestone: ideas
wave: 28
package: packages/worldgen
owns:
  - packages/worldgen/src/groves/**
depends_on: []
critical_path: false
size: M
design: [56-seed-carrying.md]
---

## Goal

Given planting records, say how well each fits its place and how far it has grown at a time, and place its plants as an overlay through the existing placement code.

Idea G6 (Seed carrying). Flag-only (`?flags=seed-carrying`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Lineage tolerances from the tree of life; climate fields; the plant placement functions (`placePlants`) as merged.

## Produces

- `groveFit(ctx, lineage, pos): { score, limitingFactor }` and `groveExtent(planting, fit, timeS): { radiusM, density }`: pure.
- `grovePlants(ctx, plantings, tile, timeS)`: instances in the layout native plants use.
- Budget: under 0.3 ms added per tile with 8 groves touching it.

## Steps

1. Tests first: a perfect fit reaches the size limit in the stated time; a poor fit never does; no planting means identical tiles to today.
2. Build; workbench page that plants a grove and scrubs time.

## Definition of done

Tests and budget pass; workbench screenshots at a week, a month and a season.

## Out of scope

Gathering and planting actions.
