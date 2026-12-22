// The day thread (task web-day-thread, design 81, decision 2026-12-22-come-back-to-what-you-left): what a player leaves on a ring draws them back to it. On by default on solo rings; `?flags=no-day-thread` switches it off. The front page's way home is in `main.ts`.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

const flag: FeatureFlag = {
  name: 'day-thread',
  stage: 'core',
  task: 'web-day-thread',
  defaultEnabled: true,
  hub: {
    label: 'Come Back Tomorrow',
    milestone: 'm4-transit-lore-building',
    description: 'Come back to the fire you left burning and the grove you planted.',
  },
  turnsOn:
    'Coming back: the front page opens where you left a fire or a grove, a short note says what changed, and a fire is offered once a day',
  apply(app) {
    if (!app.spec || app.address?.shared) return undefined;
    let stopped = false;
    let stop: (() => void) | undefined;
    mountLazyFlag(
      () => import('../day-thread/mount.ts'),
      ({ mountDayThread }) => {
        if (!stopped) stop = mountDayThread(app);
      },
      {
        isStopped: () => stopped,
        onError: (err: unknown) => obs.error(err, { source: 'day-thread-flag' }),
      },
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
};

export default flag;
