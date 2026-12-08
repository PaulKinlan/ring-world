---
id: render-surface-materials
title: "Terrain materials from the surface library, tinted per province"
milestone: M1.5
wave: 7
package: packages/render
owns:
  - packages/render/src/terrain/materials/**
  - packages/render/src/terrain/terrain-material.wgsl
  - tools/bench/gpu-checks/render-surface-materials.ts
depends_on: [render-terrain, assets-surface-library, contract-render-hifi]
critical_path: false
size: L
design: [33-visual-target.md, 34-rendering-pipeline.md, 15-province-themes.md, 03-procedural-generation.md]
---

## Goal

Ground with detail at every distance (33 pillar 4): height-blended layers from the scanned library, triplanar on cliffs, coloured by the province palette, fading to the layer's average far away so nothing tiles.

## Consumes

Terrain material ids and heights from `render-terrain`; province palettes and material sets from `content`; the packed library and manifest from `assets-surface-library`.

## Produces

- `terrain/materials/` streaming of the library after first view (1K on laptops, 2K
  hero), with a flat fallback until it arrives.
- `terrain-material.wgsl`: up to 2 (laptop) or 4 (hero) layers per pixel chosen by slope,
  height, moisture and material id; height-based blending; triplanar above a slope
  threshold; strata colour bands for banded provinces; distance fade to averages; output
  to colour and `normalRoughness`.
- The terrain pass calls it in place of M1's flat material colours (one include).

## Steps

1. Tests on the layer-weight mirror: weights sum to 1; triplanar weights are continuous.
2. Implement behind `?flags=surfaces`; screenshots per province theme.

## Definition of done

- Tests pass; software captures of three provinces show distinct ground at 2 m, 50 m and 1 km.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-surface-materials` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Terrain GPU time with materials on (within the terrain line of 34: laptop 2.0 ms, hero 2.4 ms); close-up screenshots on `ref-first-light` and `ref-high-day`.

## Out of scope

Digging and edited volumes (M2). Decals.
