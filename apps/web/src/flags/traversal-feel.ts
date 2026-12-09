// ?flags=traversal-feel (Refs #331): enables brisk exploration walking (4.0 m/s),
// Shift sprint (9.5 m/s), momentum strider (15 m/s + downhill boost), 120 ms coyote time
// & jump buffer, walk-mode scroll pace, smooth damped 25 m/s Free-Fly, and reduced-motion-safe
// dynamic FOV inside @arcward/sim. Auto-discovered by the Flag Hub with zero main-thread cost.
import { TRAVERSAL_FEEL_FLAG } from '@arcward/sim';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: TRAVERSAL_FEEL_FLAG,
  task: 'player-controller',
  turnsOn:
    'Brisk 4 m/s exploration walk, 9.5–15 m/s momentum strider, 120 ms coyote/jump buffer, smooth 25 m/s Free-Fly & reduced-motion-safe dynamic FOV',
};

export default flag;
