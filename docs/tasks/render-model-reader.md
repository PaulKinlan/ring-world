---
id: render-model-reader
title: "Render: runtime .glb reader and model store"
milestone: M2
wave: 14
package: packages/render
owns:
  - packages/render/src/models/glb.ts
  - packages/render/src/models/glb.test.ts
  - packages/render/src/models/store.ts
  - packages/render/src/models/store.test.ts
depends_on: [contract-models, render-core]
critical_path: false
size: S
design: [04-rendering.md, 34-rendering-pipeline.md, 08-performance-and-observability.md, 24-streaming-and-lod.md]
---

## Goal

Fetch, decode and hold models in the render worker, inside a memory budget.

## Consumes

`DecodedModel`, `MODEL_VERTEX_LAYOUT`, `ModelManifest`, `BUDGETS.modelsVramMb`, `modelLoadMs` from `@arcward/core`. Until `tools-model-glb` lands, tests build runtime bytes by hand from the layout.

## Produces

- `readModelGlb(bytes: ArrayBuffer): DecodedModel`: the runtime subset only; views into the buffer, no copies; clear errors for anything else.
- `createModelStore(device, manifest, fetchBytes)`: `request(id, lod)`, `get(id, lod)` returning GPU buffers or undefined while loading, byte-capped cache with eviction by last use, everything released on device loss and `destroy()`.
- `obs` metrics `render.models.load` (hist) and `models.vram` (gauge).

## Steps

1. Tests first: reader cases in Node; store eviction, double request, failure and release with a fake device.
2. Implement.

## Definition of done

- Decode of a 40,000-triangle model within `modelLoadMs`. Timing tests use `measureBudget` from `@arcward/perfkit`.
- No allocation on `get`.

## Out of scope

Drawing anything (`render-model-pass`).
