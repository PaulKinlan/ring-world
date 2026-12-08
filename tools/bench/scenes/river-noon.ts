import type { BenchScene } from '../src/types.ts';

/** Noon walk beside a flowing river valley on a small ring (docs/tasks/render-water.md, 35-water.md). */
const scene: BenchScene = {
  id: 'river-noon',
  description: 'Noon walk following a flowing river bend with refraction, foam and reflections.',
  address: '/r/amber-reach?class=small&t=0.5&flags=render-water',
  quality: 'low',
  durationS: 10,
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 12, u: -18, h: 10 }, look: [0.32, -0.22] },
    { atS: 5, pos: { ts0: 0, s: 52, u: -14, h: 10 }, look: [0.22, -0.24] },
    { atS: 10, pos: { ts0: 0, s: 92, u: -16, h: 10 }, look: [0.18, -0.22] },
  ],
};

export default scene;
