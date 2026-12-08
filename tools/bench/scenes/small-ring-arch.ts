import type { BenchScene } from '../src/types.ts';

/** Small ring, looking up the arch while walking (plan section 13). */
const scene: BenchScene = {
  id: 'small-ring-arch',
  description: 'Small ring, looking up the arch while walking.',
  address: '/r/amber-hollow?class=small&t=0.5',
  quality: 'high',
  durationS: 30,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.2] },
    { atS: 10, pos: { ts0: 0, s: 60, u: 0, h: 1.7 }, look: [0, 0.65] },
    { atS: 20, pos: { ts0: 0, s: 120, u: 10, h: 1.7 }, look: [0.08, 0.95] },
    { atS: 30, pos: { ts0: 0, s: 180, u: 0, h: 1.7 }, look: [0, 0.45] },
  ],
};

export default scene;
