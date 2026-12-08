import type { BenchScene } from '../src/types.ts';

/** Great ring forest walk and overview climb sweeping all three tree LOD bands (docs/tasks/render-trees.md). */
const scene: BenchScene = {
  id: 'great-forest-walk',
  description:
    'Great ring low-quality flight across a pristine highland forest on /r/greenwood sweeping all three tree LOD bands.',
  address: '/r/greenwood?class=great&t=0.5',
  quality: 'low',
  flags: ['render-trees'],
  durationS: 60,
  keyframes: [
    // Anchored at tile (2, 900000, 500000) = (ts0: 3_600_000, u: 128_000_128), verified 868 live
    // trees/tile via parseAddress + placePlants (datum height 651.1 m -> 568.6 m -> 531.4 m).
    { atS: 0, pos: { ts0: 3_600_000, s: 32, u: 128_000_128, h: 669 }, look: [0.06, -0.18] },
    { atS: 15, pos: { ts0: 3_600_002, s: 0, u: 128_000_140, h: 675 }, look: [0.1, -0.2] },
    { atS: 30, pos: { ts0: 3_600_004, s: 0, u: 128_000_128, h: 682 }, look: [0.04, -0.22] },
    { atS: 45, pos: { ts0: 3_600_006, s: 0, u: 128_000_116, h: 618 }, look: [0.08, -0.22] },
    { atS: 60, pos: { ts0: 3_600_000, s: 32, u: 128_000_128, h: 678 }, look: [0.06, -0.2] },
  ],
};

export default scene;
