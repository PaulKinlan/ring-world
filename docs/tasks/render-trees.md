---
id: render-trees
title: "Draw trees: instanced meshes near, impostors far"
milestone: M1.5
wave: 5
package: packages/render
owns:
  - packages/render/src/trees/**
  - packages/render/workbench/trees.html
  - tools/bench/scenes/great-forest-walk.ts
  - tools/bench/gpu-checks/render-trees.ts
depends_on: [contract-plants, render-terrain, worldgen-plants, worldgen-tree-shapes, bench-harness]
critical_path: false
size: L
design: [12-living-world.md, 04-rendering.md, 24-streaming-and-lod.md]
---

## Goal

Trees that give the ground a sense of scale: full shapes around the player, cheap
stand-ins out to a few kilometres, with fades and no pops, inside the GPU budget on an
integrated GPU.

## Consumes

`RenderPass`, `FrameContext`, `PASS_ORDER.trees`, `PlantTile`, `TreeMesh`, `PlantJob`
from `core`; the job pool handle and quadtree selection from `render-terrain` (plant
tiles follow the terrain's level 2 tiles); frame uniforms (light, wind placeholder,
camera-relative origin).

## Produces

- `trees/pass.ts` (order 220), found by the pass glob.
- `trees/residency.ts`: asks for `genPlants` for level 2 tiles within 3 km, nearest
  first, keeps a fixed pool with least recently used eviction, respects
  `uploadBytesPerFrame`.
- `trees/meshes.ts`: asks for `genTreeMesh` the first time a species variant is seen;
  one shared vertex and index buffer.
- `trees/impostors.ts`: renders each species variant once into an atlas of 8 views
  around by 2 elevations (colour, normal, depth-in-alpha, 128 px tiles), rebuilt on
  ring change, spread over frames.
- Three bands, each an instanced draw per species variant, each using a prefix of the
  tile's instances (they are rank-sorted): full mesh to 120 m; simplified mesh to
  500 m; impostor quads to 3 km with the count thinned to 50% and then 20% while each
  quad grows to keep total cover. Bands cross-fade by dithered alpha over their last
  20%.
- Lighting matches terrain (same light uniforms, plate shadow dimming); wind sway in
  the vertex shader from `attrs.y`; depth written, so the atmosphere pass hazes trees.
- Quality levels: low halves every distance.
- Bench scene `tools/bench/scenes/great-forest-walk.ts` (added as one new file by this
  task, by agreement with `bench-harness`).

## Steps

1. Tests on the CPU side first: band selection and prefix counts for a given camera;
   residency ordering and eviction; atlas layout maths.
2. Workbench with a synthetic `PlantTile` and a real `TreeMesh`; then impostors; then
   live tiles.
3. Screenshots at 10 m, 200 m, 1 km and from 2 km up, for two presets.

## Definition of done

Tests pass; no visible pop while walking or flying through the bands (video or
screenshots in the PR); `great-forest-walk` holds 60 frames per second at low quality
on an integrated GPU with the trees pass under 2.5 ms of GPU time; device loss
recovers.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-trees` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Trees pass GPU time on `great-forest-walk` (budget 2.5 ms, low quality, integrated GPU) and the scene's frame rate; a capture walking and flying through the three bands to look for pops; full-resolution screenshots at 10 m, 200 m, 1 km and from 2 km up.

## Out of scope

Tree shadows on the ground (later, with shadow maps); collision with trunks
(follow-up for `player-controller`); forest colour beyond 3 km and on the arch.
