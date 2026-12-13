---
id: cylinder-gpu-measure
title: "Measure a closed cylinder's frame on real GPUs against its budget lines"
milestone: M6
wave: 6
package: tools/bench
owns:
  - docs/log/                                  # the measurement log
  - docs/design/36-oneill-cylinders.md         # "Frame budgets" numbers only
depends_on: [contract-cylinder-gpu-budgets]
critical_path: false
size: S
design: [36-oneill-cylinders.md, 34-rendering-pipeline.md]
---

## Goal

Hold the cylinder to `CYLINDER_GPU_BUDGETS_MS` with real numbers before either cylinder flag goes
on by default.

## Steps

1. On a real laptop GPU (1080p, `q=low`) and a real hero GPU (1440p, `q=high`), open
   `/r/glasshouse?cylinder=banded-cylinder&flags=oneill-cylinder,cylinder-light-sources` and the
   `deep-cylinder` link, and record per-pass GPU time from the perf HUD or `pnpm trace` at three
   views: on the land looking along the axis, looking up at the far land, and at an end cap.
2. Compare each against `cylinderFrameGpuBudgetsMs(tier)`; record the numbers in a log and in
   design 36's "Frame budgets" paragraph.
3. A miss is a follow-up issue on the pass that misses; the flags stay off until it is fixed.

## Definition of done

Numbers from both tiers in the log, every miss filed. Cloud containers have no GPU: this needs a
person's machine or a remote run on one.
