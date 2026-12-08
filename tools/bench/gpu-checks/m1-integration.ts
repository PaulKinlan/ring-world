// Real-GPU check for task `m1-integration` (docs/tasks/m1-integration.md, "Needs a real
// GPU"; decision 2026-12-08-rr4-real-gpu-checks). Discovered by
// `pnpm bench --gpu-check m1-integration`, run on Paul's computer.
//
// The real game page with every M1 feature on by default (no extra flags): the four
// benchmark scenes of plan section 13, and full-resolution screenshots of each preset,
// one on the ground and one looking up at the arch. The frame rate is held to 60 fps by
// `render.interval`, the time between render-worker frames (#267).
import type { GpuCheckSpec } from '../src/types.ts';

const presets = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;

const gpuCheck: GpuCheckSpec = {
  taskId: 'm1-integration',
  scenes: ['great-noon-walk', 'great-dusk-climb', 'orbital-sunset-pan', 'small-ring-arch'],
  // Per-pass budgets from the render task files; with these the whole frame fits in
  // 16.7 ms (60 fps, plan section 1). There is no whole-frame GPU histogram (gpu-timer.ts),
  // so the frame rate itself is held by `render.interval`.
  budgetsMs: {
    // 60 fps: one display refresh is 16.7 ms and a missed one makes an interval of 33 ms,
    // so a p95 under 18 ms means fewer than 1 frame in 20 missed its refresh. The margin
    // over 16.7 covers vsync jitter and the obs histogram's bucket width (about 8%).
    // FRAME_INTERVAL_METRIC in packages/core/src/metric-names.ts.
    'render.interval': 18,
    // The values of FRAME_BUDGET_MS.renderCpu and BUDGETS in packages/core/src/budgets.ts
    // (tool-bench may not depend on core).
    'render.frame': 3,
    'gpu.sky': 1.5,
    'gpu.terrain': 4,
    'gpu.atmosphere': 1,
  },
  screenshots: presets.flatMap((c) => [
    {
      name: `${c}-ground`,
      address: `/r/amber-hollow?class=${c}&t=0.4`,
      settleMs: 4000,
      caption: `${c} preset, standing on the ground in the morning`,
    },
    {
      name: `${c}-arch`,
      address: `/r/amber-hollow?class=${c}&t=0.4&look=0,40`,
      settleMs: 4000,
      caption: `${c} preset, looking up at the arch (real overview map)`,
    },
  ]),
};

export default gpuCheck;
