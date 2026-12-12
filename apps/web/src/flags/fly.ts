// ?flags=fly (task walking-skeleton): the page starts in fly mode instead of walk mode. The mode is read from the resolved flags in `app.ts`, `interaction-v2/boot.ts` and `waypoints/boot.ts`; this file only registers the name so the Flag Hub lists it beside every other URL flag.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'fly',
  task: 'walking-skeleton',
  turnsOn: 'Start in fly mode instead of walking',
};

export default flag;
