import type { BenchScene } from '../src/types.ts';

// Resolved absolute RingPos for /r/amber-hollow/basne-gen/158.72,457.728?class=tuned
// (groundH ≈ 44.58 m + 1.7 m eye height) so `pnpm bench` keyframes and visual shots match.
const POS = { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 } as const;

/** Reference view 1 (33-visual-target): open edge, star low behind camera, arch climbing out of haze. */
const scene: BenchScene = {
  id: 'ref-first-light',
  description: 'Reference view: open edge, star low behind you, arch climbing out of the haze.',
  address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=0,9',
  // Core M1 reference baseline (#1080): keeps SwiftShader CI and M1 fallback checks fast & deterministic.
  flags: ['no-render-hifi'],
  quality: 'high',
  durationS: 2,
  keyframes: [
    { atS: 0, pos: { ...POS }, look: [0, 0.157] },
    { atS: 2, pos: { ...POS }, look: [0, 0.157] },
  ],
};

export default scene;
