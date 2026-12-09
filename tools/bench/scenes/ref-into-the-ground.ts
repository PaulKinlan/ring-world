import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/fes-du?class=tuned at alt=175 m
// (~69 m above the 106.21 m valley floor, clear of close foreground tree sway while facing the
// steep +315 m rising rocky wall and arch) with `?flags=digging` active (design 16).
const POS = { ts0: 974_848, s: 0, u: 1_048_576, h: 175 } as const;

/** Reference view 7 (33-visual-target): valley approach facing a steep rocky mountain wall with digging active. */
const scene: BenchScene = {
  id: 'ref-into-the-ground',
  description:
    'Reference view: valley approach facing a steep rocky mountain wall with digging active.',
  address: '/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4',
  quality: 'high',
  durationS: 2,
  flags: ['digging'],
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0.244, 0.07] },
    { atS: 2, pos: { ...POS }, look: [0.244, 0.07] },
  ],
};

export default scene;
