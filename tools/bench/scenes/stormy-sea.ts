import type { BenchScene } from '../src/types.ts';

/** Open sea overlook with Gerstner waves, wind chop and shoreline foam (docs/tasks/render-water.md). */
const scene: BenchScene = {
  id: 'stormy-sea',
  description:
    'Coastal overlook facing open sea waves with strong wind chop and reflected sky arch.',
  address: '/r/tidewater-basin?class=bishop&t=0.34&flags=render-water',
  quality: 'high',
  durationS: 10,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: -42, h: 14 }, look: [0.68, -0.16] },
    { atS: 5, pos: { ts0: 0, s: 18, u: -40, h: 14 }, look: [0.82, -0.14] },
    { atS: 10, pos: { ts0: 0, s: 36, u: -42, h: 14 }, look: [0.72, -0.16] },
  ],
};

export default scene;
