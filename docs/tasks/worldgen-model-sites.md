---
id: worldgen-model-sites
title: "Worldgen: where ruins and stations stand"
milestone: M2
wave: 14
package: packages/worldgen
owns:
  - packages/worldgen/src/models/**
  - packages/worldgen/src/index.ts   # additive export only
depends_on: [contract-models, worldgen-terrain, worldgen-water-carve]
critical_path: false
size: M
design: [03-procedural-generation.md, 15-province-themes.md, 28-lore-and-discovery.md]
---

## Goal

Decide, from the seed alone, where built things stand, so the same ruin is in the same place for everyone.

## Consumes

`ModelSite`, `ModelSites`, `BUDGETS.modelSitesMs` from `@arcward/core`; `RingContext`, `heightAt`, `waterAt`, province and slope queries from worldgen.

## Produces

- `modelSitesFor(ctx, key: TileKey): ModelSites`: sparse, clustered sites (most tiles have none), never in water or on slopes over 25 degrees, denser on `failing` and `wrecked` rings' old settlement belts, yaw and scale from the seed. Pure and deterministic; no worker message yet.
- Sites agree across tile borders (decided from a lattice wider than the tile).

## Steps

1. Tests first: determinism, no site in water or on steep ground, border agreement, density bounds on all presets.
2. Implement.
3. Browser timing test within budget.

## Definition of done

- Within `modelSitesMs` a tile. Timing tests use `measureBudget` from `@arcward/perfkit`.
- Detmath only (repo determinism check passes).

## Out of scope

A worker job kind, loading or drawing models, flattening ground under sites.
