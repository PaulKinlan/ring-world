// ?flags=year-scrub (task web-year-scrub, #4950, design 59, idea G9): photo mode's drawer
// gains a year row. Turn its dial to see the view at another day of the year, play the
// year slowly, or save it as a short clip. A view only: no clock moves and nothing is
// saved. This file hands the render worker a private MessagePort for the season
// keyframes. Heavy code stays behind a dynamic import.
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { YearScrubController } from '../year-scrub/boot.ts';
import { isSeasonLookPreviewAllowed } from '../year-scrub/model.ts';

export const YEAR_SCRUB_FLAG = 'year-scrub';
export { isSeasonLookPreviewAllowed };

const YEAR_SCRUB_PORT_TOKEN = '__arcwardYearScrubPort';
const YEAR_SCRUB_BOOT = {
  bootPorts: [{ worker: 'render', token: YEAR_SCRUB_PORT_TOKEN }],
} as const;

let configuredWorkerFlags: readonly string[] | undefined;

const flag: FeatureFlag = {
  name: YEAR_SCRUB_FLAG,
  task: 'web-year-scrub',
  turnsOn:
    'Watch a year pass: a year dial in photo mode shows the view at any day of the year, plays the year, and saves it as a clip (a view only, no clock moves)',
  configure(opts) {
    configuredWorkerFlags = opts.workerFlags;
    return configureDeclarativeBoot(YEAR_SCRUB_BOOT, opts);
  },
  apply(app) {
    const workerFlags = configuredWorkerFlags;
    configuredWorkerFlags = undefined;
    const renderPort = claimBootPort(app, YEAR_SCRUB_PORT_TOKEN);
    const seasonLookEnabled = isSeasonLookPreviewAllowed(workerFlags, app.address?.flags);
    let stopped = false;
    let controller: YearScrubController | undefined;
    void import('../year-scrub/boot.ts').then(
      ({ attachYearScrub }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachYearScrub(app, { renderPort, seasonLookEnabled });
      },
      () => {
        // An optional feature: a failed load never stops the game.
        closeBootPortQuietly(renderPort);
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
