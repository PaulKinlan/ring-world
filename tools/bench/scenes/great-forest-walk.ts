import type { BenchScene } from '../src/types.ts';

/** Great ring forest walk and overview climb sweeping all three tree LOD bands (docs/tasks/render-trees.md). */
const scene: BenchScene = {
  id: 'great-forest-walk',
  description:
    'Great ring low-quality walk and gentle glide across forest LOD bands (full mesh, simplified mesh, impostors).',
  address: '/r/amber-hollow?class=great&t=0.5',
  quality: 'low',
  flags: ['render-trees'],
  durationS: 60,
  keyframes: [
    { atS: 0, pos: { ts0: 12, s: 24, u: 32, h: 1.7 }, look: [0.22, 0.04] },
    { atS: 15, pos: { ts0: 13, s: 56, u: 44, h: 1.7 }, look: [0.3, 0.02] },
    { atS: 30, pos: { ts0: 15, s: 40, u: 28, h: 12 }, look: [0.18, -0.06] },
    { atS: 45, pos: { ts0: 17, s: 16, u: 12, h: 45 }, look: [0.26, -0.18] },
    { atS: 60, pos: { ts0: 19, s: 0, u: 32, h: 1.7 }, look: [0.22, 0.04] },
  ],
};

export default scene;
