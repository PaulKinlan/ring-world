---
id: worldgen-water-carve
title: "Carve terrain to the rivers, fill the water tile data, and answer waterAt"
milestone: M1.5
wave: 7
package: packages/worldgen
owns:
  - packages/worldgen/src/water/carve/**
  - packages/worldgen/src/water/water-at.ts
  - packages/worldgen/src/water/index.ts
  - packages/worldgen/src/terrain/layers.ts   # the carve hook and material by water only
  - packages/worldgen/src/terrain/tile.ts     # filling the optional water arrays only
  - packages/worldgen/src/terrain/__golden__/**
  - packages/worldgen/src/overview/**         # water mask from the network only
depends_on: [worldgen-water-network]
critical_path: false
size: L
design: [35-water.md, 03-procedural-generation.md]
---

## Goal

Make the ground agree with the network: valleys around rivers, flat lakes, streams by
formula, and one `Water` service that says what water is at any point.

## Consumes

The packed network and features from `worldgen-water-network`; the height and material
functions in `terrain/layers.ts`; `Water`, `WaterSample` and the optional `TileData`
water arrays from `contract-water`.

## Produces

- `carve/valley.ts`: the height function blends toward a valley profile around each
  river reach (width and depth from discharge), so banks are above the bed and no
  stream runs uphill; lake floors are below the lake level. Away from water the height
  is unchanged to the last bit.
- `carve/streams.ts`: inside a lattice cell, small streams follow the cell's flow
  direction with a noise meander: a direct formula, no neighbour lookups.
- `water-at.ts`: `createWater(ctx): Water`. `waterAt` returns kind, surface height,
  depth and flow for seas (the existing water level), lakes, rivers and streams.
  Budget 2 µs a call (`BUDGETS.waterAtUs`).
- `terrain/tile.ts` fills `waterSurface`, `waterFlow` and `waterKind`; materials come
  from height against the local water surface, not only the global sea level.
- The overview's water mask includes great rivers and lakes wide enough to see.
- New golden files for terrain (the generator is `1-dev`, so goldens may change:
  decision `2026-12-08-generator-version-dev`); say so in the log.

## Steps

1. Tests: along 1,000 random river paths, the surface height never rises downstream;
   `waterAt` on a bank is `none`; tile seams still match (the existing seam suite must
   pass unchanged); a tile's water arrays agree with `waterAt` at every sample.
2. Wire the `Water` service into the worldgen worker beside `Ground` (same message
   pattern), without changing `Ground`.
3. Update goldens with `pnpm golden:update`, and review the diff by eye in a PNG.

## Definition of done

Tests, seam suite and budgets pass; before-and-after PNGs of the same three places in
the PR; the game on the preview shows river valleys (drawn as flat water-material
ground until `render-water` lands).

## Out of scope

Groundwater and flooded caves (with caves, 16); the fill resolver (M2); drawing.
