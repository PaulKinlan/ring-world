import type { BenchScene } from '../src/types.ts';

/** Reference view 4 (33-visual-target): ~1 km up overlooking a valley/lake and distant ridges. */
const scene: BenchScene = {
  id: 'ref-from-the-ridge',
  description: 'Reference view: ~1 km up over a valley and water, distant ridges fading to blue.',
  address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.38&alt=1000&look=10,-7',
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1000 }, look: [0.175, -0.122] },
    { atS: 2, pos: { ts0: 0, s: 0, u: 0, h: 1000 }, look: [0.175, -0.122] },
  ],
};

export default scene;
