---
id: worldgen-terrain
title: "The world function: height, materials, tiles and ray queries"
milestone: M1
wave: 3
package: packages/worldgen
owns:
  - packages/worldgen/src/context/**
  - packages/worldgen/src/terrain/**
  - packages/worldgen/src/worker.ts
  - packages/worldgen/src/index.ts
  - packages/worldgen/golden/**
  - packages/worldgen/workbench/terrain.html
depends_on: [noise, ringspec, content-ring-classes, transport]
critical_path: true
size: L
design: [03-procedural-generation.md, 04-rendering.md, 10-digging-and-building.md]
---

## Goal

The pure world function of 03 for M1: `f(ring, position, detail)` giving height and
material, the tile generator the renderer streams, and the ground queries the player
and the survey pointer use. Seams tested, not assumed.

## Consumes

`noise`, `rng`, `detmath`, `content` (materials, province styles), `RingSpec`,
`TileKey`, `TileData`, `Ground`, coord helpers from `core`; `serveJobs` from `transport`.

## Produces

As in plan section 7: `ringContext`, `heightAt`, `sampleCoarse`, `generateTile`,
`raycastGround`, plus `groundFor(ctx): Ground` (heightAt and a capsule sweep against
the height field), and `startWorldgenWorker(scope)` serving `GenJob`s of kind `genTile` with transport's
`serveJobs<GenJob, GenResult>` and taking `setRing` from its `onMessage` (and
`genOverview` once `worldgen-overview` adds it, through a handler registry found by
`import.meta.glob('./**/job.ts')`, at any depth, so `overview/job.ts` and the plant
jobs under `life/` register without editing the worker).

M1 layers (plan section 7): builder bands, provinces (jittered grid, blend weights near
borders), rim spill mountains, fbm plus ridged local terrain with octaves cut by tile
level; materials from height, slope and water level; `minH`/`maxH` per tile.

## Steps

1. Seam tests first: independently generated neighbour tiles share edge samples bit for
   bit (random tiles at every level, and the pair either side of `ts = 0`); a coarse tile
   agrees with the average of its four children within the omitted octaves' amplitude;
   `Math.fround(heightAt(...))` equals the level-0 tile sample at the same point (coarser
   levels are checked against the omitted-octave bound instead).
2. Golden fingerprints (`fingerprint64` from `rng`) for 20 tiles per preset, stored in
   `golden/1-dev/`; `pnpm golden:update worldgen` rewrites them and the PR must say why.
3. Implement. Allocation per tile limited to the result arrays.
4. Bench: tile generation and `heightAt` against the budgets in plan section 7.
5. Workbench: a 2D height and material map with sliders for ring preset and zoom level.

## Definition of done

Seam and golden tests pass in Node and Chromium; budgets met and logged; `raycastGround`
returns the right hit for rays from 2 m to 100 km above ground (tests against brute-force
marching).

## Out of scope

The overview (`worldgen-overview`), caves and volumes (M2), life (M3), notability and
ranked sector features (20; a later task).
