import type { BenchScene } from '../src/types.ts';

/** Great ring, flying from the ground to 40 km at a shadow edge (plan section 13). */
const scene: BenchScene = {
  id: 'great-dusk-climb',
  description: 'Great ring, flying from the ground to 40 km at a shadow edge.',
  address: '/r/amber-hollow?class=great&t=0.73',
  quality: 'high',
  durationS: 30,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 2 }, look: [0, 0.08] },
    { atS: 6, pos: { ts0: 0, s: 120, u: 0, h: 120 }, look: [0.1, -0.05] },
    { atS: 14, pos: { ts0: 0, s: 800, u: 200, h: 2_000 }, look: [0.2, -0.18] },
    { atS: 22, pos: { ts0: 0, s: 3_000, u: 500, h: 12_000 }, look: [0.1, -0.28] },
    { atS: 30, pos: { ts0: 0, s: 8_000, u: 0, h: 40_000 }, look: [0, -0.2] },
  ],
};

export default scene;
