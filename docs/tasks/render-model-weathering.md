---
id: render-model-weathering
title: "Colour-free model material: culture palette, ring condition, province weathering"
milestone: M2
wave: 15
package: packages/render
owns:
  - packages/render/src/models/material/**
depends_on: [render-models, render-surface-materials]
critical_path: false
size: M
design: [15-province-themes.md, 28-lore-and-discovery.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

One model looks at home on every ring. Models carry no colour; the shader colours them from who built them, how old the ring is and where they stand, so a small kit reads as many different places.

## Consumes

The mask word (material id, ambient occlusion, edge wear) from `contract-models`. `RingSpec.condition`, the province material sets and palettes that `render-surface-materials` already binds, and the light and shadow hooks of the lit pass.

## Produces

- `material.wgsl` and its bind group in `packages/render/src/models/material/`: base colour from an 8-entry builder palette picked by material id and a per-ring culture seed; edge wear brightens and roughens edges; ambient occlusion darkens crevices.
- Weathering by `RingSpec.condition`: none on `pristine`, stains on `weathered`, rust and patina on `failing`, heavy on `wrecked`. Province accumulation on upward-facing surfaces (dust, snow or moss from the province's material set).
- Per-instance variation from the tint seed, so two copies side by side differ.
- Workbench controls in `pnpm wb models`: condition, province, culture seed.

## Steps

1. Tests first: the palette and weathering maths as pure functions (Node), then a browser test that the same model under two conditions and two provinces gives different, non-flat images.
2. Implement the shader and bind group; replace the placeholder material from `render-models`.
3. Screenshots of one model across four conditions and three provinces in the PR (AGENTS.md rule 11).

## Definition of done

- No colour texture or baked colour is read anywhere.
- `gpu.models` stays within budget with the material on.
- The screenshots show clearly different, coherent looks; visual sign-off stays with Paul.

## Out of scope

Detail normal textures and compressed textures. Emissive lights on models. Damage states.
