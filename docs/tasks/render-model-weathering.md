---
id: render-model-weathering
title: "Render: colour-free model material (culture palette, ring condition, province)"
milestone: M2
wave: 14
package: packages/render
owns:
  - packages/render/src/models/material/**
depends_on: [contract-models, render-surface-materials]
critical_path: false
size: M
design: [15-province-themes.md, 28-lore-and-discovery.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

One model looks at home on every ring. Models carry no colour; the shader colours them from who built them, how old the ring is and where they stand.

## Consumes

The mask word from `contract-models`; `RingSpec.condition`; the province material sets and palettes `render-surface-materials` binds. Developed against its own small test harness, so it does not wait for the pass.

## Produces

- Pure functions (also used by tests): `culturePalette(seed): Rgb[8]`, `weatherAmount(condition)`, `accumulation(province, upFacing)`.
- `material.wgsl.ts` exporting `modelSurface()`: base colour by material id and culture seed, edge wear, ambient occlusion, weathering by condition (none, stains, rust and patina, heavy), province dust, snow or moss on upward faces, per-instance variation from the tint seed.
- The bind group layout and a `writeModelMaterialUniforms()` helper.

## Steps

1. Tests first for the pure functions; then a browser test rendering a sphere with the WGSL under two conditions and two provinces: images differ and are not flat.
2. Implement.
3. Last step, after `render-model-pass` merges: swap its placeholder `modelSurface()` for this one (a note on that task's issue, one small PR).

## Definition of done

- No colour texture or baked colour is read.
- Screenshots of one shape across four conditions and three provinces in the PR (AGENTS.md rule 11); visual sign-off stays with Paul.

## Out of scope

Detail textures, emissive lights, damage states.
