import type { BenchScene } from '../src/types.ts';

export default {
  id: 'great-journey',
  description: 'Great Ring weather route to Antipode Station (300 ms cold, 20 ms warm p95)',
  address: '/r/ring-great',
  flags: ['weather'],
  quality: 'low',
  durationS: 1,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 100 }, look: [0, 0] },
    { atS: 1, pos: { ts0: 0, s: 0, u: 0, h: 100 }, look: [0, 0] },
  ],
} satisfies BenchScene;
