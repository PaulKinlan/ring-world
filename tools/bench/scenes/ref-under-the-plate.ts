import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/dos-ne?class=great
// (continental ridge groundH ≈ 154.21 m + 1.7 m eye height overlooking a 40 m valley and hills)
// at t=0.752 (sunVisible ≈ 0.506, right on the great-ring shadow-plate dusk terminator) so
// `pnpm bench` keyframes and visual shots match.
const POS = { ts0: 6_926_336, s: 0, u: 59_768_832, h: 155.91 } as const;

/** Reference view 6 (33-visual-target): great ring, the shadow-plate edge moving across the land. */
const scene: BenchScene = {
  id: 'ref-under-the-plate',
  description: 'Reference view: great ring with the shadow-plate edge moving across the land.',
  address: '/r/amber-hollow/dos-ne?class=great&t=0.752&look=0,6',
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0, 0.105] },
    { atS: 2, pos: { ...POS }, look: [0, 0.105] },
  ],
};

export default scene;
