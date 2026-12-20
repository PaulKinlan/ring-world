// ?flags=sidekick-build (docs/design/77-sidekick-building.md, #7249, #7205):
// Registers the experimental `sidekick-build` opt-in flag ahead of #7205 so downstream
// sidekick-build consumers (expanded building catalogue, render build capture, sim/web
// build features) pass the Flag Hub single-source registry gate with zero runtime cost on
// bare `/`. Full integration wiring lands in #7205 (`web-sidekick-build-integration`).
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SIDEKICK_BUILD_FLAG = 'sidekick-build';

const flag: FeatureFlag = {
  name: SIDEKICK_BUILD_FLAG,
  task: 'web-sidekick-build-integration',
  stage: 'experimental',
  ownerIssue: 7205,
  hub: {
    label: 'Sidekick Building',
    milestone: 'other',
    description:
      'Prompt-driven sidekick blueprint building, layout scripts, and build-check capture (requires AI Sidekick).',
    implies: ['sidekick'],
  },
  turnsOn:
    'Prompt-driven sidekick building behind ?flags=sidekick-build (requires sidekick; full wiring in #7205)',
};

export default flag;
