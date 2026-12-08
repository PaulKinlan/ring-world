---
id: render-atmosphere
title: "Aerial perspective that joins terrain to the sky"
milestone: M1
wave: 4
package: packages/render
owns:
  - packages/render/src/atmosphere/**
  - packages/render/workbench/atmosphere.html
depends_on: [render-sky, render-terrain]
critical_path: true
size: M
design: [01-physics-and-scale.md, 04-rendering.md]
---

## Goal

Distance haze over terrain, using the same air model as the sky pass, so that land
fades into the arch with no visible seam (04 "What makes it feel big").

## Consumes

Depth and colour targets; the sky pass's haze parameters (shared WGSL include from
`sky/`); ring atmosphere fields of `RingSpec`.

## Produces

`atmosphere/pass.ts` (order 300): a full-screen pass reading depth, applying in-scatter
and extinction for a flat air slab (precomputed transmittance and in-scatter LUTs in the
style of Hillaire, rebuilt on ring or sun change), with plate shadow dimming.

## Steps

1. Tests on the TypeScript mirror of the LUT maths: transmittance monotonic with
   distance; matches the sky pass's haze at the far plane within 1%.
2. Implement; screenshots at the terrain/sky boundary for each preset.

## Definition of done

No visible seam where terrain ends (Paul's eye, screenshots in PR); GPU time under
1 ms at 1080p on an integrated GPU.

## Out of scope

Clouds, volumetric light shafts (later).
