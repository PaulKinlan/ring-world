---
id: contract-cylinder-gpu-budgets
title: "Core contract: GPU budget lines for what only a closed cylinder draws"
milestone: M6
wave: 6
package: packages/core
owns:
  - packages/core/src/budgets.ts       # additive CYLINDER_GPU_BUDGETS_MS and cylinderFrameGpuBudgetsMs only
  - packages/core/src/budgets.test.ts
depends_on: [core-contracts]
critical_path: false
size: S
design: [36-oneill-cylinders.md, 34-rendering-pipeline.md, 08-performance-and-observability.md]
---

## Goal

Decision `2026-12-09-oneill-cylinder-first-version` says window bands and end caps "get their own
budget lines in `@arcward/core` before the render work merges, and the frame budgets hold". The
render work merged without them. Add the lines, so a measurement has something to be held to.

## Produces

- `CYLINDER_GPU_BUDGETS_MS` per quality tier: `endCapSky` (a share of `sky`), `windowStrips` (a
  share of `terrain`), `effects` (every cylinder-only effect pass together) and `effectsFrom`
  (what pays for the effects: laptop headroom, hero `clouds`).
- `cylinderFrameGpuBudgetsMs(tier)`: the ring frame's groups with the effects taken out of
  `effectsFrom`, plus the effects.

## Definition of done

- Strictly additive: `GPU_PASS_BUDGETS_MS` and `FRAME_BUDGET_MS` unchanged.
- Tests: a line per tier; each cylinder frame sums to no more than the tier's GPU budget; end caps
  and window strips fit inside the groups they share.
- Numbers are provisional until `cylinder-gpu-measure` measures them on real GPUs.

## Out of scope

Measuring, and any change to a render pass.
