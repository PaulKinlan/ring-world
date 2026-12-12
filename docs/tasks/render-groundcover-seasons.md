---
id: render-groundcover-seasons
title: "Ground cover through the year: spring flowers, summer straw, buried under snow"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/groundcover/**
depends_on: [render-season-look]
critical_path: false
size: M
design: [62-the-land-through-the-year.md]
---

## Goal

Grass and small plants show the season: flowers in spring, straw in a dry summer and in
winter, short and hidden under lying snow.

## Consumes

`SEASON_LOOK_WGSL` helpers (`render-season-look`); `SpeciesGpu` and `bloomAccent`
(`groundcover/species.ts`, `groundcover.wgsl`); optionally `leafHabitOf` once
`content-leaf-habit` has merged.

## Produces

- Blade colour tints toward straw by `dry` and by low `leaf`.
- Flower accents show by `bloom`.
- Blades shorten and fade by `snow` so the terrain's snow reads as lying over them; culling
  skips fully buried clumps so winter costs less, not more.

## Steps

1. Tests first: at neutral the ground cover goldens are unchanged; new goldens at spring,
   dry summer and deep winter values; culling test for buried clumps.
2. Shader terms, then the cull change.

## Definition of done

Tests pass; added GPU time measured and recorded in the log; screenshots in `docs/log/ui/`;
works behind `?flags=season-look` once `web-season-look` has merged; `pnpm check` passes.

## Needs a real GPU

Real timing; check that the snow edge between grass and terrain snow looks continuous.
Label `needs-gpu-check`.

## Out of scope

Terrain snow (`render-terrain-seasons`); new species.
