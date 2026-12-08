import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/basne-gen/158.72,457.728?class=tuned
// (groundH ≈ 44.58 m + 1.7 m eye height), framed slightly upward to capture cumulus decks
// across open sky above the horizon downs at high noon (docs/design/33-visual-target.md #3).
const POS = { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 } as const;

/** Reference view 3 (33-visual-target): noon on open downs, cumulus shadows crossing the land. */
const scene: BenchScene = {
  id: 'ref-high-day',
  description:
    'Reference view: noon on open downs, cumulus decks and cloud shadows crossing the land.',
  address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.5&look=12,11',
  quality: 'high',
  durationS: 20,
  flags: ['render-clouds'],
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0.209, 0.192] },
    { atS: 20, pos: { ...POS }, look: [0.209, 0.192] },
  ],
};

export default scene;
