// ?flags=contextual-hud (Concept Sweep Lens 1 #4, #2822):
// Smoothly hides dormant telemetry panels (thermals, caves-hud, weather-hud, craft, flight-deck)
// until live explorer/craft/weather/cave state makes them relevant, with `Alt+Shift+K` peek-all.
import { obs } from '@arcward/obs';
import type { ContextualHudHandle } from '../contextual-hud/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const CONTEXTUAL_HUD_FLAG = 'contextual-hud';

const flag: FeatureFlag = {
  name: CONTEXTUAL_HUD_FLAG,
  task: 'contextual-hud',
  hub: {
    label: 'Contextual Hud',
    milestone: 'other',
    description:
      'Quietly fades idle HUD chrome during exploration; hover edges or press Alt+Shift+K to reveal.',
  },
  defaultEnabled: true,
  turnsOn:
    'Contextual auto-show HUD declutter hiding dormant telemetry panels until relevant (Alt+Shift+K peek all)',
  apply(app) {
    let stopped = false;
    let handle: ContextualHudHandle | undefined;

    mountLazyFlag(
      () => import('../contextual-hud/boot.ts'),
      ({ attachContextualHud }) => {
        if (stopped) return;
        handle = attachContextualHud(app);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) {
            obs.error(err, { source: 'contextual-hud-flag' });
          }
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
