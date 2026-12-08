import type { BenchScene } from '../src/types.ts';

/** Reference view 1 (33-visual-target): open edge, star low behind camera, arch climbing out of haze. */
const scene: BenchScene = {
  id: 'ref-first-light',
  description: 'Reference view: open edge, star low behind you, arch climbing out of the haze.',
  address: '/r/amber-hollow?class=tuned&t=0.268&look=0,9',
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.157] },
    { atS: 2, pos: { ts0: 0, s: 0, u: 0, h: 1.7 }, look: [0, 0.157] },
  ],
};

export default scene;
