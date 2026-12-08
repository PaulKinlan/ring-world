import type { BenchScene } from '../src/types.ts';

/**
 * High-speed traverse near the great-ring shadow edge for the WCAG 2.2 SC 2.3.1 3 Hz
 * photosensitive flash-rate gate (docs/design/30-accessibility.md, issue #184).
 */
const scene: BenchScene = {
  id: 'flash-eclipse-pan',
  description: 'Fast dusk eclipse-edge climb checking <= 3 Hz photosensitive flash compliance.',
  address: '/r/amber-hollow?class=great&t=0.74',
  quality: 'low',
  durationS: 6,
  flags: ['render-sky'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 40 }, look: [0, 0.14] },
    { atS: 3, pos: { ts0: 12, s: 0, u: 0, h: 1_200 }, look: [Math.PI * 0.5, 0.2] },
    { atS: 6, pos: { ts0: 24, s: 0, u: 0, h: 4_000 }, look: [0, 0.1] },
  ],
};

export default scene;
