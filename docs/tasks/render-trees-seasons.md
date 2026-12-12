---
id: render-trees-seasons
title: "Trees through the year: autumn colour, bare branches, snow on canopies"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/trees/**
depends_on: [render-season-look, content-leaf-habit]
critical_path: false
size: M
design: [62-the-land-through-the-year.md]
---

## Goal

Trees show the season: deciduous leaves turn and fall, evergreens stay, snow sits on canopies.
Near meshes and impostors agree, and nothing is re-baked when the season changes.

## Consumes

`SEASON_LOOK_WGSL` helpers (`render-season-look`); `leafHabitOf`, `autumnColourOf`
(`content-leaf-habit`); `packSpeciesPalette` in `trees/palette.ts` (the free alpha slots of
leafA / leafB can carry habit and an autumn colour index, or add a vec4 per species).

## Produces

- Species palette carries habit and autumn colour.
- Near tree shader and `impostor-draw.wgsl`: deciduous leaf colour lerps to autumn by `turn`;
  leaves thin by `leaf` with a stable per-leaf hash (alpha reject, no flicker under TAA);
  evergreens darken slightly as `leaf` falls; up-facing leaves whiten by `snow`.
- Shadow casting follows the thinning (bare trees cast thinner shadows).

## Steps

1. Tests first: palette packing of the new fields; at neutral, the tree goldens are unchanged;
   a new golden for the same view at "deep autumn" and "deep winter" values.
2. Palette, near shader, impostor draw, shadows.

## Definition of done

Tests pass; added GPU time measured in the trees workbench and recorded in the log (budget:
the trees' share of 0.1 ms total, design 62); screenshots of four seasons in
`docs/log/ui/`; works in the game behind `?flags=season-look` once `web-season-look` has
merged (until then, the workbench); `pnpm check` passes.

## Needs a real GPU

Real timing at laptop and hero tier; check that thinning does not shimmer at a distance.
Label the pull request `needs-gpu-check`.

## Out of scope

Falling leaf particles; growth or death of trees; ground cover and terrain.
