---
id: render-model-workbench
title: "Render: models workbench and real-GPU check scene"
milestone: M2
wave: 15
package: packages/render
owns:
  - packages/render/workbench/models.html
  - packages/render/workbench/models.ts
  - tools/bench/gpu-checks/render-models.ts
depends_on: [render-model-reader, render-model-pass]
critical_path: false
size: S
design: [04-rendering.md, 34-rendering-pipeline.md, 08-performance-and-observability.md, 33-visual-target.md]
---

## Goal

A page to look at any model under any light, and a measured scene that says whether models fit the frame budget.

## Consumes

`createModelStore`, the model pass, the bench runner's GPU-check format.

## Produces

- `pnpm wb models`: pick a model, orbit, force a level of detail, switch star class, ring condition and province.
- GPU check `render-models`: 2,000 instances of three models at 1080p on the laptop tier, reporting `gpu.models` against `BUDGETS.modelsGpuMs`.

## Steps

1. Build the page on the existing workbench pattern.
2. Add the check scene and run it headless for shape; real numbers come from a real GPU run.

## Definition of done

- Works with generated test models when `assets/models/` is empty.

## Out of scope

Editing models.
