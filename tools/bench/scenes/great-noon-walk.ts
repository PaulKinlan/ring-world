import type { BenchScene } from '../src/types.ts';

/** Great ring, walking 60 s across a province at noon (plan section 13). */
const scene: BenchScene = {
  id: 'great-noon-walk',
  description: 'Great ring, walking 60 s across a province at noon.',
  address: '/r/amber-hollow?class=great&t=0.5',
  quality: 'high',
  durationS: 60,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.05] },
    { atS: 15, pos: { ts0: 0, s: 90, u: 12, h: 1.7 }, look: [0.18, 0.08] },
    { atS: 30, pos: { ts0: 0, s: 180, u: 0, h: 1.7 }, look: [-0.15, 0.04] },
    { atS: 45, pos: { ts0: 0, s: 270, u: -12, h: 1.7 }, look: [0.12, 0.1] },
    { atS: 60, pos: { ts0: 0, s: 360, u: 0, h: 1.7 }, look: [0, 0.05] },
  ],
};

export default scene;
