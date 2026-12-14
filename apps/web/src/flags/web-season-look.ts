// ?flags=season-look (task web-season-look, #5211, design 62): samples the season look at
// the camera's place and displayed time at most once a second, eases smoothly, and sends it
// to the render worker so trees, grass, ground, and water change through the year. Active by
// default on high start (`living-ring`), skipped cleanly on `lowStart`, and toggleable via
// `?flags=no-season-look`. Heavy code stays behind a dynamic import.
import { defaultWorkers } from '../app.ts';
import type { SeasonLookController } from '../season-look/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const SEASON_LOOK_FLAG = 'season-look';

interface PendingBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  transferred: boolean;
  claimed: boolean;
}

const pending: PendingBoot[] = [];

function closeQuietly(port: MessagePort | null | undefined): void {
  try {
    port?.close();
  } catch {
    // Already closed or transferred.
  }
}

const flag: FeatureFlag = {
  name: SEASON_LOOK_FLAG,
  stage: 'core',
  defaults: { group: 'living-ring', order: 12 },
  task: 'web-season-look',
  hub: {
    label: 'Season Look',
    milestone: 'm3-living-ring',
    description: 'Year-round seasonal colour progression across trees, grass, ground & water.',
  },
  turnsOn:
    'The land through the year: samples the season look at the camera place and sends it to the renderer so trees, grass, ground, and water change with the seasons',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingBoot = {
      port1: channel?.port1 ?? null,
      port2: channel?.port2 ?? null,
      transferred: false,
      claimed: false,
    };
    pending.push(entry);
    if (entry.port2) {
      const base = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = base(kind, index);
        if (kind === 'render' && !entry.transferred && entry.port2) {
          entry.transferred = true;
          try {
            worker.postMessage({ __arcwardSeasonLookPort: true, port: entry.port2 }, [entry.port2]);
          } catch {
            closeQuietly(entry.port2);
          }
        }
        return worker;
      };
    }
    return () => {
      const i = pending.indexOf(entry);
      if (i >= 0) pending.splice(i, 1);
      if (!entry.claimed) closeQuietly(entry.port1);
      if (!entry.transferred) closeQuietly(entry.port2);
    };
  },
  apply(app) {
    const entry = pending.shift();
    if (entry) entry.claimed = true;
    const renderPort = entry?.port1 ?? null;
    let stopped = false;
    let controller: SeasonLookController | undefined;
    mountLazyFlag(
      () => import('../season-look/boot.ts'),
      ({ attachSeasonLook }) => {
        if (stopped) {
          closeQuietly(renderPort);
          return;
        }
        controller = attachSeasonLook(app, { renderPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeQuietly(renderPort);
        },
      },
    );
    return () => {
      stopped = true;
      if (controller) controller.stop();
      else closeQuietly(renderPort);
      controller = undefined;
    };
  },
};

export default flag;
