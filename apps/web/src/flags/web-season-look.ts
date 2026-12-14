// ?flags=season-look (task web-season-look, #5211, design 62): samples the season look at
// the camera's place and displayed time at most once a second, eases smoothly, and sends it
// to the render worker so trees, grass, ground, and water change through the year. Active by
// default on high start (`living-ring`), skipped cleanly on `lowStart`, and toggleable via
// `?flags=no-season-look`. Heavy code stays behind a dynamic import.
import type { SeasonLookController } from '../season-look/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const SEASON_LOOK_FLAG = 'season-look';

const SEASON_LOOK_PORT_TOKEN = '__arcwardSeasonLookPort';

const flag: FeatureFlag = {
  name: SEASON_LOOK_FLAG,
  stage: 'core',
  defaults: { group: 'living-ring', order: 12 },
  task: 'web-season-look',
  bootPorts: [{ worker: 'render', token: SEASON_LOOK_PORT_TOKEN }],
  hub: {
    label: 'Season Look',
    milestone: 'm3-living-ring',
    description: 'Year-round seasonal colour progression across trees, grass, ground & water.',
  },
  turnsOn:
    'The land through the year: samples the season look at the camera place and sends it to the renderer so trees, grass, ground, and water change with the seasons',
  apply(app) {
    const renderPort = claimBootPort(app, SEASON_LOOK_PORT_TOKEN);
    let stopped = false;
    let controller: SeasonLookController | undefined;
    mountLazyFlag(
      () => import('../season-look/boot.ts'),
      ({ attachSeasonLook }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSeasonLook(app, { renderPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
        },
      },
    );
    return () => {
      stopped = true;
      if (controller) controller.stop();
      else closeBootPortQuietly(renderPort);
      controller = undefined;
    };
  },
};

export default flag;
