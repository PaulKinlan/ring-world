---
id: content-water-looks
title: "Water looks per province theme"
milestone: M1.5
wave: 5
package: packages/content
owns:
  - packages/content/src/water/**
  - packages/content/src/schemas/water-look.schema.json
depends_on: [m1-integration]
critical_path: false
size: S
design: [35-water.md, 15-province-themes.md, 33-visual-target.md]
---

## Goal

One data file per water look, so the colour, clarity and glow of water vary by province
theme (15) without any code knowing theme names.

## Consumes

The content loader and in-package schema checker (`load.ts`, `schema-check.ts`), and the
province styles in `province-styles/`.

## Produces

- `water/<key>.json`, one per look, at least: `clear-teal`, `turquoise-shallows`,
  `silt-brown`, `peat-black`, `mirror-still`, `glow-green` and a `default`. Fields:
  `key`, `name`, `absorptionPerM` (RGB, how fast each colour is lost with depth),
  `scatterRGB`, `foamRGB`, `roughness`, `emissiveRGB` (zero unless it glows),
  `waveScale` (0 still to 1 open sea).
- `waterLooks(): readonly WaterLook[]` and `waterLookFor(provinceStyleKey): WaterLook`
  (falls back to `default`), exported from the package index. Province styles name
  their look by key in a new optional `waterLook` field; this task adds the field to
  the styles that exist.

## Steps

1. Schema and files; loader test that every file passes and every province style
   resolves to a look.

## Definition of done

Tests pass; values are physically plausible (absorption strongest in red for clear
water) and noted with a one-line source or reasoning in each file's `note` field.

## Out of scope

Shaders, and any look that needs new textures.
