// ?flags=traversal-feel (Refs #331): enables brisk exploration walking (4.0 m/s),
// Shift sprint (9.5 m/s), momentum strider (15 m/s + downhill boost), 120 ms coyote time
// & jump buffer, walk-mode scroll pace, smooth damped 25 m/s Free-Fly, and reduced-motion-safe
// dynamic FOV inside @arcward/sim. Auto-discovered by the Flag Hub with zero main-thread cost
// (flag string inlined to avoid pulling @arcward/sim eagerly into bare `/` cold boot; exact
// parity with `@arcward/sim` TRAVERSAL_FEEL_FLAG is pinned in `traversal-feel.test.ts`).
import type { FeatureFlag } from '../skeleton/flags.ts';

const TRAVERSAL_FEEL_FLAG = 'traversal-feel';

const flag: FeatureFlag = {
  name: TRAVERSAL_FEEL_FLAG,
  // Brisk walk, sprint and coyote-jump game feel (#331, #3718, #4785). On by default through `defaults` so the worker flags, README.md and the Flag Hub all list it (#5006).
  defaults: { group: 'core', order: 6 },
  task: 'player-controller',
  turnsOn:
    'Brisk 4 m/s walk, Shift/touch 9.5–15 m/s sprint & strider, crisp braking, 120 ms coyote/jump buffer, variable-height jump arc, curb step-up, damped 25 m/s Free-Fly & reduced-motion-safe FOV',
};

export default flag;
