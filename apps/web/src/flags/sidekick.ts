// ?flags=sidekick (docs/tasks/web-sidekick-integration.md, #4881):
// Wires voice/text commands, sim ref-resolver, on-device brain, sim sidekick entity & terraform,
// render SK4 drone, HUD panel, and SK6 WebMCP capabilities behind a lazy dynamic import so bare `/`
// pays zero sidekick implementation bytes.
import { obs } from '@arcward/obs';
import type { SidekickController } from '../sidekick/boot.ts';
import { getBootHostMeta } from '../skeleton/flag-helpers.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SIDEKICK_FLAG = 'sidekick';

const flag: FeatureFlag = {
  name: SIDEKICK_FLAG,
  task: 'web-sidekick-integration',
  stage: 'experimental',
  ownerIssue: 4881,
  hub: {
    label: 'AI Sidekick',
    milestone: 'other',
    description: 'On-device AI survey drone with voice/text commands, terraforming, and WebMCP.',
  },
  turnsOn:
    'On-device AI sidekick drone with voice/text commands, terraforming, HUD panel, and WebMCP tools',
  apply(app) {
    if (!app.spec) return undefined;
    const simWorker = getBootHostMeta(app)?.getSimWorker?.() ?? null;
    let stopped = false;
    let controller: SidekickController | undefined;

    void import('../sidekick/boot.ts').then(
      ({ attachSidekick }) => {
        if (stopped) return;
        controller = attachSidekick(app, { simWorker });
      },
      (err: unknown) => {
        obs.error(err, { source: 'sidekick-flag' });
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
