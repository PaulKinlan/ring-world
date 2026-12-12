---
id: render-water-ice
title: "Still water ices over in deep winter"
milestone: ideas
wave: 30
package: packages/render
owns:
  - packages/render/src/water/**
depends_on: [render-season-look]
critical_path: false
size: S
design: [62-the-land-through-the-year.md]
---

## Goal

Lakes and ponds freeze over in deep winter (choice SL4): an ice surface with its own tint and
roughness and no waves. Rivers keep flowing and water level does not change.

## Consumes

`SEASON_LOOK_WGSL` helpers (`render-season-look`); the water pass's still and flowing water
distinction and `setLook` (`water/pass.ts`).

## Produces

- An ice term in the water shader by `snow` and cold, on still water only, fading in at the
  shore first.
- No change at neutral.

## Steps

1. Tests first: at neutral the water goldens are unchanged; a new golden at deep winter;
   rivers unchanged at deep winter.
2. Shader term.

## Definition of done

Tests pass; GPU time recorded; screenshots in `docs/log/ui/`; works behind
`?flags=season-look`; `pnpm check` passes.

## Needs a real GPU

Real look of ice reflections. Label `needs-gpu-check`.

## Out of scope

Walking on ice (sim); water level through the year.
