import type { BenchScene } from '../src/types.ts';

const Q = Math.PI / 4;

/** Orbital, slow 360-degree pan at sunset (plan section 13). */
const scene: BenchScene = {
  id: 'orbital-sunset-pan',
  description: 'Orbital, slow 360-degree pan at sunset.',
  address: '/r/amber-hollow?class=orbital&t=0.75',
  quality: 'high',
  durationS: 20,
  // 45-degree steps keep shortest-angle interpolation moving smoothly in one direction.
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [0, 0.08] },
    { atS: 2.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [Q, 0.08] },
    { atS: 5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [2 * Q, 0.1] },
    { atS: 7.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [3 * Q, 0.12] },
    { atS: 10, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [Math.PI, 0.1] },
    { atS: 12.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [-3 * Q, 0.08] },
    { atS: 15, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [-2 * Q, 0.06] },
    { atS: 17.5, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [-Q, 0.08] },
    { atS: 20, pos: { ts0: 0, s: 0, u: 0, h: 50 }, look: [0, 0.08] },
  ],
};

export default scene;
