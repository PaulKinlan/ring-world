// ?flags=no-internal-pixel-cap turns the renderer's internal pixel budget off (comparisons, screenshots). The budget is on by default, so the switch is the standard opt-out of this flag: the renderer reads `no-internal-pixel-cap` (`packages/render/src/frame/hifi-hooks.ts`), and this file registers the flag so the Flag Hub lists it and writes the opt-out token when it is turned off. It has no page code of its own.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'internal-pixel-cap',
  task: 'render-hifi-integration',
  hub: {
    label: 'Internal Pixel Cap',
    milestone: 'other',
    description:
      'Caps how many pixels the renderer draws internally on big screens (Retina, 4K, 5K), so the frame stays inside its GPU budget. Turn it off for comparisons and screenshots.',
  },
  defaultEnabled: true,
  turnsOn: 'Cap the renderer’s internal pixels per frame on big screens',
};

export default flag;
