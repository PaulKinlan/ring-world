---
id: render-models
title: "Model loader and instanced model pass behind ?flags=models"
milestone: M2
wave: 14
package: packages/render
owns:
  - packages/render/src/models/**
  - packages/render/workbench/models.html
  - packages/render/workbench/models.ts
  - tools/bench/gpu-checks/render-models.ts
depends_on: [contract-models, render-core, render-hifi-integration, render-shadows]
critical_path: false
size: M
design: [04-rendering.md, 08-performance-and-observability.md, 24-streaming-and-lod.md, 34-rendering-pipeline.md]
---

## Goal

Draw models from `assets/models/` in the world with our own renderer: load, upload, pick a LOD by distance, draw instanced, cast and receive shadows. Behind `?flags=models`, drawing nothing when no instances are given.

## Consumes

The vertex layout, `ModelManifest` and budgets from `@arcward/core`. `RenderPass`, `PASS_ORDER`, the prepass and shadow conventions from `render-hifi-integration` and `render-shadows`. Runtime `.glb` files as written by `tools-model-import`; until that lands, tests build the same bytes in memory from the contract.

## Produces

- `packages/render/src/models/glb.ts`: a reader for the runtime subset only (one buffer, the contract's attributes). Rejects anything else with a clear error. No general glTF support.
- `packages/render/src/models/store.ts`: fetch, decode and upload in the render worker, with a byte-capped cache (`BUDGETS.modelsVramMb`), eviction by last use, and full release on device loss and `destroy()`.
- `packages/render/src/models/pass.ts`: auto-discovered pass. Instances arrive as a packed `Float32Array` (camera-relative position, yaw, scale, model index, tint seed). Draws in the opaque prepass and the lit pass (depth `equal`), and into the shadow cascades. LOD by projected size with a short cross-fade band so pops do not show.
- A placeholder lit material: mask word shown as neutral stone with ambient occlusion. The real look is `render-model-weathering`.
- `packages/render/workbench/models.html` (`pnpm wb models`): one model, orbit camera, LOD override, all four star classes.
- `obs` metrics: `gpu.models`, `render.models.load` (hist), `models.vram` (gauge).

## Steps

1. Tests first: glb reader round trip and rejection cases (Node); store eviction and release (Node, fake device); one-frame browser test that a cube instance changes pixels and writes depth.
2. Implement reader, store, pass, workbench.
3. Add the GPU check scene: 2,000 instances of three models on the laptop tier.

## Definition of done

- With the flag off, or with no instances, the frame is byte-identical to before and the pass costs nothing.
- `gpu.models` within `BUDGETS.modelsGpuMs` in the GPU check scene (`needs-gpu-check` until measured on real hardware); zero allocations per frame in `encode()`.
- Timing tests use `measureBudget` from `@arcward/perfkit`.

## Out of scope

Deciding where models stand in the world (worldgen placement is a later task). Skinned animation. GPU-driven indirect draws and occlusion culling (add when instance counts need them).
