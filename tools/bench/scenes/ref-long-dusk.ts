import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/basne-gen/158.72,457.728?class=tuned
// (groundH ≈ 44.58 m + 1.7 m eye height) so `pnpm bench` keyframes and visual shots match.
const POS = { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 } as const;

/** Reference view 3 (33-visual-target): land in dusk shadow, arch still lit overhead. */
const scene: BenchScene = {
  id: 'ref-long-dusk',
  description: 'Reference view: the land in dusk shadow while the arch remains lit overhead.',
  address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.762&look=180,18',
  // Core M1 reference baseline (#1080): keeps SwiftShader CI and M1 fallback checks fast & deterministic.
  flags: ['no-render-hifi'],
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [Math.PI, 0.314] },
    { atS: 2, pos: { ...POS }, look: [Math.PI, 0.314] },
  ],
};

export default scene;
