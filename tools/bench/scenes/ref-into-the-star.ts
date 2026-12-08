import type { BenchScene } from '../src/types.ts';

/** Reference view 2 (33-visual-target): same place turned round, backlit hills, star low ahead. */
const scene: BenchScene = {
  id: 'ref-into-the-star',
  description: 'Reference view: same place turned round, backlit ground/hills, star low ahead.',
  address: '/r/amber-hollow?class=tuned&t=0.268&look=180,6',
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [Math.PI, 0.105] },
    { atS: 2, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [Math.PI, 0.105] },
  ],
};

export default scene;
