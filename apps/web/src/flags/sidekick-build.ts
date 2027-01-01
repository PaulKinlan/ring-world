// ?flags=sidekick-build (docs/design/77-sidekick-building.md, #7249, #7205):
// Hub implications don't run for direct URLs. Boot the drone in the same worker.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SIDEKICK_BUILD_FLAG = 'sidekick-build';

const flag: FeatureFlag = {
  name: SIDEKICK_BUILD_FLAG,
  task: 'web-sidekick-build-integration',
  stage: 'experimental',
  bootWorkerFlags: ['sidekick'],
  apply(app) {
    if (!app.spec || !app.flags.includes('sidekick') || !app.flags.includes('building')) return;
    let stopped = false;
    let dispose: (() => void) | undefined;
    void import('../sidekick/build-integration/panel.ts')
      .then(({ connect }) => {
        if (!stopped) dispose = connect(app);
      })
      .catch((error: unknown) => obs.error(error, { source: 'sidekick-build' }));
    return () => {
      stopped = true;
      dispose?.();
    };
  },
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
