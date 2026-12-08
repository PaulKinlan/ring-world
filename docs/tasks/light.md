---
id: light
title: "Day and night: shadow squares and orbital light"
milestone: M1
wave: 3
package: packages/light
owns:
  - packages/light/**
depends_on: [ringspec, detmath]
critical_path: false
size: M
design: [02-star-and-day-night.md, 01-physics-and-scale.md]
---

## Goal

Pure functions for where the star is and how lit any place is, for each light scheme,
plus the packing of the same model into GPU uniforms (plan section 9).

## Consumes

`RingSpec`, `LightSample`, the light block offsets in `frame-uniforms.ts` from `core`;
`detmath`.

## Produces

`lightAt`, `lightUniforms`, `dayLengthS`, `timeForDayFraction` (plan section 9), plus
`lightWgsl: string`: the WGSL functions the sky pass includes, kept beside a TypeScript
mirror in the same folder.

## Steps

1. Tests: shadow squares give the spec's day length and day-to-night ratio at every
   `s`; dusk duration matches the star's angular radius and plate speed; the
   terminator moves at the plate's ground speed; orbital: the star rises and sets once
   per rotation, noon elevation follows tilt;
   CPU vs WGSL-mirror agreement at 1,000 sample points.
2. Implement; allocation-free `lightAt` with an `out` variant for per-frame use.
3. Workbench: a strip chart of light over one day at a chosen `s`, for each preset.

## Definition of done

Tests pass; workbench runs; dusk length and day length per preset in the log.

## Out of scope

Damaged lights (stalled plates); artificial light (task `light-artificial`, which adds
its own folder; this task returns a constant for it until then).
