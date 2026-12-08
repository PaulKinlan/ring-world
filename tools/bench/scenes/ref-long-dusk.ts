import type { BenchScene } from '../src/types.ts';

/** Reference view 3 (33-visual-target): land in dusk shadow, arch still lit overhead. */
const scene: BenchScene = {
  id: 'ref-long-dusk',
  description: 'Reference view: the land in dusk shadow while the arch remains lit overhead.',
  address: '/r/amber-hollow?class=tuned&t=0.762&look=180,18',
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [Math.PI, 0.314] },
    { atS: 2, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [Math.PI, 0.314] },
  ],
};

export default scene;
