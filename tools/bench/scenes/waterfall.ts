import type { BenchScene } from '../src/types.ts';

/** Cataract waterfall and rim-cascade benchmark scene (`docs/tasks/render-waterfalls.md`). */
const scene: BenchScene = {
  id: 'waterfall',
  description: '300 m escarpment waterfall base and rim-cascade mist sweep at daylight.',
  address: '/r/amber-hollow?class=tuned&t=0.45',
  quality: 'high',
  durationS: 8,
  flags: ['render-sky', 'render-terrain', 'render-atmosphere', 'render-water', 'render-waterfalls'],
  keyframes: [
    { atS: 0, pos: { ts0: 2, s: 12, u: -48, h: 22 }, look: [2.85, 0.24] },
    { atS: 4, pos: { ts0: 2, s: 44, u: -36, h: 28 }, look: [2.72, 0.28] },
    { atS: 8, pos: { ts0: 2, s: 12, u: -48, h: 22 }, look: [2.85, 0.24] },
  ],
};

export default scene;
