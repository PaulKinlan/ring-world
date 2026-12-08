// Real-GPU check definition for task `light-artificial` (docs/tasks/light-artificial.md,
// "Needs a real GPU"; decision 2026-12-08-rr4-real-gpu-checks).
// Discovered automatically by `pnpm bench --gpu-check light-artificial`.
//
// Captures full-resolution screenshots of the axis line (`copper-arch`) and the track sun
// (`amber-hollow`) at day, dusk and night on the small and tuned presets, and measures sky
// pass GPU time (budget: 1.5 ms at 1080p).
import type { BenchScene, GpuCheckSpec } from '../src/types.ts';

const artificialSkyScene: BenchScene = {
  id: 'light-artificial-sky-pan',
  description: 'Slow pan under artificial light on a small ring to measure sky pass GPU time',
  address: '/r/copper-arch?class=small&light=artificial&t=0.5',
  quality: 'high',
  durationS: 8,
  flags: ['render-sky'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 320 }, look: [0, 0.55] },
    { atS: 4, pos: { ts0: 0, s: 0, u: 0, h: 320 }, look: [Math.PI, 0.7] },
    { atS: 8, pos: { ts0: 0, s: 0, u: 0, h: 320 }, look: [2 * Math.PI, 0.55] },
  ],
};

const gpuCheck: GpuCheckSpec = {
  taskId: 'light-artificial',
  flags: ['render-sky'],
  budgetsMs: {
    'gpu.sky': 1.5,
  },
  scenes: [artificialSkyScene],
  screenshots: [
    // Small ring — axis-line (ring name `copper-arch` deterministically selects `axis-line`)
    {
      name: 'small-axis-line-day',
      address: '/r/copper-arch?class=small&light=artificial&t=0.5&look=0,50&alt=320',
      caption: 'Small ring, artificial axis-line at noon (t=0.5)',
    },
    {
      name: 'small-axis-line-dusk',
      address: '/r/copper-arch?class=small&light=artificial&t=0.75&look=0,50&alt=320',
      caption: 'Small ring, artificial axis-line at dusk (t=0.75)',
    },
    {
      name: 'small-axis-line-night',
      address: '/r/copper-arch?class=small&light=artificial&t=0&look=0,50&alt=320',
      caption: 'Small ring, artificial axis-line at midnight (t=0)',
    },
    // Small ring — track-sun (ring name `amber-hollow` deterministically selects `track-sun`)
    {
      name: 'small-track-sun-day',
      address: '/r/amber-hollow?class=small&light=artificial&t=0.54&look=0,56&alt=320',
      caption: 'Small ring, artificial track-sun near noon (t=0.54)',
    },
    {
      name: 'small-track-sun-dusk',
      address: '/r/amber-hollow?class=small&light=artificial&t=0.68&look=0,46&alt=320',
      caption: 'Small ring, artificial track-sun at dusk (t=0.68)',
    },
    {
      name: 'small-track-sun-night',
      address: '/r/amber-hollow?class=small&light=artificial&t=0&look=0,50&alt=320',
      caption: 'Small ring, artificial track-sun at midnight (t=0)',
    },
    // Tuned ring — axis-line
    {
      name: 'tuned-axis-line-day',
      address: '/r/copper-arch?class=tuned&light=artificial&t=0.5&look=0,48&alt=320',
      caption: 'Tuned ring, artificial axis-line at noon (t=0.5)',
    },
    {
      name: 'tuned-axis-line-dusk',
      address: '/r/copper-arch?class=tuned&light=artificial&t=0.75&look=0,48&alt=320',
      caption: 'Tuned ring, artificial axis-line at dusk (t=0.75)',
    },
    {
      name: 'tuned-axis-line-night',
      address: '/r/copper-arch?class=tuned&light=artificial&t=0&look=0,48&alt=320',
      caption: 'Tuned ring, artificial axis-line at midnight (t=0)',
    },
    // Tuned ring — track-sun
    {
      name: 'tuned-track-sun-day',
      address: '/r/amber-hollow?class=tuned&light=artificial&t=0.54&look=0,56&alt=320',
      caption: 'Tuned ring, artificial track-sun near noon (t=0.54)',
    },
    {
      name: 'tuned-track-sun-dusk',
      address: '/r/amber-hollow?class=tuned&light=artificial&t=0.68&look=0,46&alt=320',
      caption: 'Tuned ring, artificial track-sun at dusk (t=0.68)',
    },
    {
      name: 'tuned-track-sun-night',
      address: '/r/amber-hollow?class=tuned&light=artificial&t=0&look=0,50&alt=320',
      caption: 'Tuned ring, artificial track-sun at midnight (t=0)',
    },
  ],
};

export default gpuCheck;
