// ?flags=lore-expedition (#5985): opt-in prototype of the three-site Builder expedition, a
// Witness / Explanation / Consequence mystery solvable in any order. It adds nothing itself:
// the default-on lore decoder reads this flag and, only once the player studies an
// inscription, plans the expedition for that region. With the flag off, no work happens.
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag that switches on the three-site Builder expedition prototype. */
export const LORE_EXPEDITION_FLAG = 'lore-expedition';

const flag: FeatureFlag = {
  name: LORE_EXPEDITION_FLAG,
  task: 'lore-three-site-expedition',
  stage: 'experimental',
  ownerIssue: 5985,
  hub: {
    label: 'Lore Expedition',
    milestone: 'm4-transit-lore-building',
    description: 'Three-site Builder mystery from real ring history, solvable in any order.',
  },
  turnsOn:
    'Three-site Builder expeditions: a witness, a record and a consequence of a real incident, found in any order (needs the lore decoder)',
};

export default flag;
