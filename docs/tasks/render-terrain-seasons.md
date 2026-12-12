---
id: render-terrain-seasons
title: "Terrain through the year: moving snow line, snow on the flats, dry grassland"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/terrain/terrain-material.wgsl
  - packages/render/src/terrain/terrain.wgsl
  - packages/render/src/terrain/materials/**
  - packages/render/src/terrain/pass.ts
depends_on: [render-season-look]
critical_path: false
size: M
design: [62-the-land-through-the-year.md]
---

## Goal

The ground shows the season without re-uploading tiles: the snow line comes down the
mountains in winter, open flat ground whitens when snow lies, grassland browns when it is dry.

## Consumes

`SEASON_LOOK_WGSL` helpers (`render-season-look`); `surfaceSnowFactor` and
`SurfaceMaterialUniforms.snowLineM` (`terrain-material.wgsl`); the CPU mirror in
`terrain/materials/weights.ts`; the snow altitude threshold in `terrain/pass.ts`.

## Produces

- Effective snow line = province snow line + `seasonExtra.w`.
- `surfaceSnowFactor` gains a lying-snow term by `snow` on flat, open ground (slope and
  flatness masks; cliffs and steep rock stay dark).
- Grass material tints toward straw by `dry`.
- CPU mirror and pass threshold match the shader (anything placed by the snow threshold keeps
  agreeing with what is drawn).

## Steps

1. Tests first: CPU mirror equals shader at sample points, with and without season; at neutral
   the terrain goldens are unchanged; new goldens at deep winter and dry summer values; tiles
   are not re-uploaded when the season look changes (count uploads).
2. Shader terms, mirror, threshold.

## Definition of done

Tests pass; added GPU time measured and recorded; screenshots in `docs/log/ui/`; works behind
`?flags=season-look` once `web-season-look` has merged; `pnpm check` passes.

## Needs a real GPU

Real timing; check the snow edge far away on the arch. Label `needs-gpu-check`.

## Out of scope

Water (`render-water-ice`); per-province season looks for far terrain (choice SL2).
