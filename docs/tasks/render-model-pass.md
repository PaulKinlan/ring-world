---
id: render-model-pass
title: "Render: instanced model pass with shadows, behind ?flags=models"
milestone: M2
wave: 14
package: packages/render
owns:
  - packages/render/src/models/pass.ts
  - packages/render/src/models/pass.browser.test.ts
  - packages/render/src/models/model.wgsl.ts
  - packages/render/src/models/lod.ts
  - packages/render/src/models/lod.test.ts
depends_on: [contract-models, render-hifi-integration, render-shadows]
critical_path: false
size: M
design: [04-rendering.md, 34-rendering-pipeline.md, 08-performance-and-observability.md]
---

## Goal

Draw model instances in the world: prepass, lit pass and shadow cascades, choosing a level of detail by size on screen.

## Consumes

`DecodedModel`, `MODEL_INSTANCE_STRIDE` and offsets, `BUDGETS.modelsGpuMs` from `@arcward/core`; `RenderPass`, `PASS_ORDER`, prepass and shadow conventions. Models arrive through an injected `getModel(index, lod)` so this task does not wait for the store: tests pass a cube built in memory.

## Produces

- Auto-discovered pass, flag `models`. `setInstances(packed: Float32Array, count)`. Opaque prepass (normal, roughness, motion), lit pass at depth `equal`, shadow cascades.
- `pickLod(projectedPx)` with a cross-fade band written to the instance `fade` slot, so changes of level do not pop.
- A placeholder material: neutral stone from the mask word with ambient occlusion, behind one WGSL function `modelSurface()` that `render-model-weathering` replaces.
- `gpu.models` timing.

## Steps

1. Tests first: `pickLod` in Node; a one-frame browser test that a cube instance changes pixels, writes depth and casts a shadow.
2. Implement.

## Definition of done

- Flag off or zero instances: frame byte-identical to before and no pass cost.
- Zero allocations per frame in `encode()`.
- `needs-gpu-check` label until measured on real hardware.

## Out of scope

Loading files, the workbench, the final material, GPU-driven culling.
