---
id: render-vegetation-look
title: "Foliage that glows: translucency, wind and shadows for trees and ground cover"
milestone: M1.5
wave: 7
package: packages/render
owns:
  - packages/render/src/vegetation-look/**
  - tools/bench/gpu-checks/render-vegetation-look.ts
depends_on: [render-hifi-integration, render-shadows, render-atmosphere-hifi]
critical_path: false
size: M
design: [33-visual-target.md, 34-rendering-pipeline.md, 12-living-world.md]
---

## Goal

Bring the plant passes to the visual bar: leaves that glow when the star is behind them, wind that moves the whole landscape together, shadows and occlusion under canopies, and forest colour that carries on past the last impostor (33 pillar 5).

## Consumes

The plant passes' shading entry points; `shadowAt`, `ambientAt`, sky light; the wind vector in the frame uniforms.

## Produces

- `vegetation-look/foliage.wgsl`: translucent foliage shading (wrap, back-light with
  the star, thickness from the mesh), leaf clump detail; the include the tree and ground
  cover shaders call.
- `vegetation-look/wind.wgsl`: one wind field (gusts travelling across the land) shared
  by trees, ground cover and, later, cloth and water ripples.
- Far-forest colour handed to the terrain material beyond the impostor range.

## Steps

1. Tests: the wind field is continuous and deterministic for a given time and place.
2. Implement by replacing the bodies of the `foliage.wgsl` and `wind.wgsl` stubs that
   `render-hifi-integration` already includes from the plant passes, keeping their
   signatures. This task does not edit the plant passes.

## Definition of done

- Tests pass; the software capture of `ref-into-the-star` shows back-lit canopies.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-vegetation-look` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Trees and ground cover GPU time with the new shading (within 34's line: laptop 1.3 ms, hero 2.2 ms); a capture of wind moving through a forest.

## Out of scope

Tree shapes and level of detail (plant tasks).
