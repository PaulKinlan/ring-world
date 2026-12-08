---
id: render-ground-cover
title: "Ground cover near the player, drawn on the GPU"
milestone: M1
wave: 4
package: packages/render
owns:
  - packages/render/src/groundcover/**
  - packages/render/workbench/groundcover.html
depends_on: [contract-plants, content-plant-species, render-terrain]
critical_path: false
size: M
design: [12-living-world.md, 04-rendering.md]
---

## Goal

Grass and small plants around the player's feet, so the ground reads at human scale.
Decoration only: nothing here is world state.

## Consumes

`RenderPass`, `PASS_ORDER.groundcover`, frame uniforms from `core`; the terrain
height and material texture arrays and tile lookup from `render-terrain`; ground-cover
species (colours, height, density) from `content`.

## Produces

`groundcover/pass.ts` (order 240): a fixed grid of blade clumps that follows the
camera in world-anchored cells (0.5 m cells out to 60 m at high quality, 30 m at
low), so blades stay put as the player moves. Per instance, in the vertex shader:
position jitter and species pick from an integer hash of the cell coordinates, height
and material sampled from the terrain textures, no blade where the material or slope
forbids it, size fading to zero over the outer 25% of the range, wind sway, colour
between the species' two leaf colours. One draw call.

## Steps

1. Tests on the TypeScript mirror of the cell hash and the fade: the same cell gives
   the same blade wherever the camera is; density matches the species value.
2. Workbench on synthetic terrain, then on live terrain.

## Definition of done

Tests pass; blades do not swim or pop when walking (video in the PR); under 1 ms of
GPU time at low quality on an integrated GPU; off at flying speeds above 50 m/s.

## Out of scope

Flowers and bushes as meshes, interaction with the player, anything placed by
worldgen.
