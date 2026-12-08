---
id: render-water
title: "Draw water: flowing rivers, lakes and seas with depth colour, foam and the arch reflected"
milestone: M1.5
wave: 8
package: packages/render
owns:
  - packages/render/src/water/**
  - packages/render/workbench/water.html
  - tools/bench/gpu-checks/render-water.ts
  - tools/bench/scenes/river-noon.ts
  - tools/bench/scenes/stormy-sea.ts
depends_on: [contract-water, contract-render-hifi, render-hifi-integration, render-reflections, worldgen-water-carve, content-water-looks]
critical_path: false
size: L
design: [35-water.md, 34-rendering-pipeline.md, 33-visual-target.md]
---

## Goal

Water that people stop to look at (33, the water pillar): it flows the way the river
runs, you can see the bed through the shallows, foam gathers where it should, and the
arch lies reflected in a still lake.

## Consumes

`PASS_ORDER.water` (280), the `sceneCopy`, `reflection` and `waterSurface` targets and
the prepass hook from `render-hifi-integration` (34, "The frame"); `reflectionAt` from
`render-reflections`; the tile water arrays (`waterSurface`, `waterFlow`, `waterKind`)
through the terrain tile cache; looks from `content-water-looks`; quality tiers from
`core`.

## Produces

- `water/pass.ts` (order 280) and its depth-only prepass variant writing
  `waterSurface`. The surface mesh reuses the terrain tile grid at the water height,
  only for tiles that have water.
- Shading: two-phase flow-mapped normals from the tile flow, so detail moves
  downstream without stretching; open-sea waves scaled by the look's `waveScale` (sum
  of Gerstner waves at the laptop tier, more octaves at hero); refraction of
  `sceneCopy` with depth-based absorption from the look; foam from shallow depth,
  speed and steep drops; reflection from `reflectionAt`, falling back to the sky and
  arch probe; emissive term for glowing looks; a cheap under-water fog and tint when
  the camera is below the surface.
- Far away: beyond the tile range, water stays the terrain's water material with a sun
  glint, so there is no visible edge where the pass stops.
- Laptop tier: single-phase flow, no refraction (tinted depth fade), probe reflection.
- Bench scenes `river-noon` and `stormy-sea`; `gpu.water` timing through `GpuTimer`.

## Steps

1. TypeScript mirrors and tests for the flow-phase blend (no pop at the phase wrap) and
   the depth absorption curve.
2. Workbench on synthetic tiles with a hand-made river, then on live tiles.
3. Switch on in the game behind `?flags=render-water`; check on the preview; then on
   by default in a second small pull request.

## Definition of done

Tests pass; software-rendered golden screenshot of the workbench; no seam between
tiles in the water surface or its normals; with the flag off the frame is unchanged.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-water` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

`gpu.water` at 1080p against the budget (0.6 ms laptop tier, 1.2 ms hero — matching `docs/design/34-rendering-pipeline.md` and `GPU_PASS_BUDGETS_MS.hero.water`) on `river-noon` and `stormy-sea`; full-resolution screenshots of a river bend, a lake with the arch reflected and a shore, for Paul's eye against 33; a 10 s capture walking along a river to look for swimming or stretching normals.

## Out of scope

Waterfalls, spray and rim cascades (`render-waterfalls`); FFT ocean, caustics and the
cosmetic shallow-water simulation (later tasks, after Paul has seen this one).
