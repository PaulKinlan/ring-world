import type { BenchScene } from '../src/types.ts';

/** Cataract waterfall and rim-cascade benchmark scene (`docs/tasks/render-waterfalls.md`). */
const scene: BenchScene = {
  id: 'waterfall',
  description:
    '2.1 km rim-cascade waterfall and volumetric mist sweep along the -W/2 wall at daylight.',
  address: '/r/amber-hollow?class=tuned&t=0.45',
  quality: 'high',
  durationS: 8,
  flags: ['render-sky', 'render-terrain', 'render-atmosphere', 'render-water', 'render-waterfalls'],
  keyframes: [
    // Frames real worldgen rim cascade in province 26 (ts0=209408, u=-7215990, drop=2112 m, Q=186 m3/s).
    { atS: 0, pos: { ts0: 209392, s: 0, u: -7214200, h: 2400 }, look: [-1.05, 0.24] },
    { atS: 4, pos: { ts0: 209408, s: 0, u: -7213800, h: 2650 }, look: [-1.57, 0.26] },
    { atS: 8, pos: { ts0: 209392, s: 0, u: -7214200, h: 2400 }, look: [-1.05, 0.24] },
  ],
};

export default scene;
