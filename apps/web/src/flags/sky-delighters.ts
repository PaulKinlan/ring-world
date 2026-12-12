// ?flags=sky-delighters (issue #192 PR 1): turns on the additive SkyDelightersPass in the render
// worker (distant hairline sister rings, seeded grazing shooting stars, smoothed <= 3 Hz
// shadow-plate diamond-ring eclipse corona, and slow dark-arch storm glows). Zero runtime cost
// when the flag is absent.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'sky-delighters',
  defaults: { group: 'm15-hifi', order: 13 },
  task: 'sky-delighters',
  hub: {
    label: 'Sky Delighters',
    milestone: 'm3-living-ring',
    description: 'Sister rings, seeded meteors, eclipse corona & upper-band spectacle.',
  },
  turnsOn: 'Night-sky spectacles: sister rings, seeded shooting stars, and eclipse corona',
};

export default flag;
