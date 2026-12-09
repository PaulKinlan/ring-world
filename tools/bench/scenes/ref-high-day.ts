import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/basne-gen/158.72,457.728?class=tuned at alt=140 m
// (above the ~25 m forest canopy so no foreground tree trunk blocks the lens) overlooking open
// rolling downs, cumulus decks, and cloud shadows crossing the land (docs/design/33-visual-target.md #3).
const POS = { ts0: 34_089_392, s: 0, u: -2_688_000, h: 140 } as const;

/** Reference view 3 (33-visual-target): noon on open downs, cumulus shadows crossing the land. */
const scene: BenchScene = {
  id: 'ref-high-day',
  description:
    'Reference view: noon on open downs, cumulus decks and cloud shadows crossing the land.',
  address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.5&alt=140&look=12,2',
  quality: 'high',
  durationS: 20,
  flags: ['render-clouds'],
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0.209, 0.035] },
    { atS: 20, pos: { ...POS }, look: [0.209, 0.035] },
  ],
};

export default scene;
