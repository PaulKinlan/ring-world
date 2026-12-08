---
id: render-sky
title: "Sky pass: arch, star, shadow plates, rim walls, stars"
milestone: M1
wave: 3
package: packages/render
owns:
  - packages/render/src/sky/**
  - packages/render/workbench/sky.html
depends_on: [render-core]
critical_path: false
size: L
design: [01-physics-and-scale.md, 02-star-and-day-night.md, 04-rendering.md]
---

## Goal

The full-screen sky of 04: the real ring drawn analytically, so what is overhead is
what is there. This is the picture M1 exists to show.

## Consumes

`RenderPass`, frame uniforms (including the light block packed by `light.lightUniforms`
and the camera's ring angle, height and across-offset computed in float64 on the CPU),
`OverviewData` (as two textures uploaded when the `overview` job result arrives; a generated
stand-in until then).

## Produces

`sky/pass.ts` (order 100) plus `sky/sky.wgsl`, and a TypeScript mirror of the shader's
geometry functions in `sky/geometry.ts` for tests:

- Ray against the inner surface of the ring cylinder, in angles relative to the camera
  (21 precision rule 5); the hit gives `(sNorm, uNorm)` and distance.
- Colour at the hit: overview albedo, water glint, day or night from the light block
  (plate shadows with penumbra, or orbital terminator), a thin blue limb and haze term.
- Star disc with limb darkening; corona when a plate covers it; plate ring itself (dark
  band with lit edges).
- Rim walls as analytic planes at `u = ±W/2` up to `rimWallHeightM`.
- Starfield from a hash, fixed to the inertial frame (it turns with the ring's spin).
- Writes no depth; terrain draws over it.

## Steps

1. Tests on `geometry.ts`: the elevation and apparent width of the arch at angle `phi`
   match 01's formulas; the hit `sNorm` is continuous across `s = 0`; precision at
   points round a great ring (camera at `s` near 0, near `C/2`, near `C`).
2. WGSL implementation matching the mirror. Golden image tests (if headless WebGPU works,
   see `render-core`) at five camera positions per preset; otherwise screenshots
   attached to the PR.
3. Workbench: preset picker, time slider, camera height slider from 2 m to 100,000 km.

## Definition of done

The four presets look right to the eye against the concept sketches in
`assets/concepts/`; sky pass GPU time under 1.5 ms at 1080p on an integrated GPU; tests pass.

## Out of scope

Clouds and weather (23, later), aerial perspective over terrain (`render-atmosphere`).
