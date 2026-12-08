import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/fes-du?class=tuned at alt=135 m
// (~29 m above the 106.21 m valley floor, facing a +315 m rising mountain wall with the arch
// rising behind the crest) with `?flags=digging` active for underground / cave-mouth rendering (design 16).
const POS = { ts0: 974_848, s: 0, u: 1_048_576, h: 135 } as const;

/** Reference view 7 (33-visual-target): valley approach facing a steep rocky mountain wall with digging active. */
const scene: BenchScene = {
  id: 'ref-into-the-ground',
  description:
    'Reference view: valley approach facing a steep rocky mountain wall with digging active.',
  address: '/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=135&look=0,6',
  quality: 'high',
  durationS: 2,
  flags: ['digging'],
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0, 0.105] },
    { atS: 2, pos: { ...POS }, look: [0, 0.105] },
  ],
};

export default scene;
