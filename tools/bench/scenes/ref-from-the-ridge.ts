import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/basne-gen/158.72,457.728?class=tuned at alt=1000 m
// so `pnpm bench` keyframes and visual captures frame the exact same view.
const POS = { ts0: 34_089_392, s: 0, u: -2_688_000, h: 1000 } as const;

/** Reference view 4 (33-visual-target): ~1 km up overlooking a valley/lake and distant ridges. */
const scene: BenchScene = {
  id: 'ref-from-the-ridge',
  description: 'Reference view: ~1 km up over a valley and water, distant ridges fading to blue.',
  address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.38&alt=1000&look=10,-7',
  // Core M1 reference baseline (#1080): keeps SwiftShader CI and M1 fallback checks fast & deterministic.
  flags: ['no-render-hifi'],
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0.175, -0.122] },
    { atS: 2, pos: { ...POS }, look: [0.175, -0.122] },
  ],
};

export default scene;
