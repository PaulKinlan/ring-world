// ?flags=starship-docks (Refs #2827):
// Enables procedural coastal & highland starship landing pads & holographic approach funnels
// (`StarshipDocksPass`, order 232) with live `prefers-reduced-motion` and config bridging
// behind a lazy import so bare `/` boots incur zero extra cold-boot JS or GPU cost.
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { StarshipDocksController } from '../starship-docks/boot.ts';

export const STARSHIP_DOCKS_FLAG = 'starship-docks';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardStarshipDocksPort' }],
} as const;

const flag: FeatureFlag = {
  name: STARSHIP_DOCKS_FLAG,
  task: 'feat-render-starship-docks',
  hub: {
    label: 'Starship Docks',
    milestone: 'other',
    description:
      'Illuminated orbital starship dock silhouettes and beacon pylons poised above ring ports.',
  },
  turnsOn:
    'Grounded octagonal starship landing pads with holographic approach funnels on coastal promontories and plateaus',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardStarshipDocksPort');

    let stopped = false;
    let controller: StarshipDocksController | undefined;

    void import('../starship-docks/boot.ts')
      .then(({ attachStarshipDocks }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachStarshipDocks(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.starship-docks.boot' });
        closeBootPortQuietly(renderPort);
      });

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
