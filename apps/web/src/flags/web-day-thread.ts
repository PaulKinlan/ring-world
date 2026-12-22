// The day thread (task web-day-thread, design 79, decision 2026-12-22-come-back-to-what-you-left): what a player leaves on a ring draws them back to it. On by default on solo rings; `?flags=no-day-thread` switches it off.
import { obs } from '@arcward/obs';
import { isSharedRoutePath, stripBase } from '../base-path.ts';
import type { DayThreadController } from '../day-thread/boot.ts';
import { homeFromFrontPage, loadRecord, setCameHome } from '../day-thread/record.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const DAY_THREAD_FLAG = 'day-thread';

let renderWorker: Worker | undefined;

/** Hands the render worker its fires port the first time there is a fire to draw. */
function openFiresPort(): MessagePort | null {
  if (!renderWorker) return null;
  const { port1, port2 } = new MessageChannel();
  renderWorker.postMessage({ __arcwardSignalFiresPort: true, port: port2 }, [port2]);
  return port1;
}

const flag: FeatureFlag = {
  name: DAY_THREAD_FLAG,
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
  configure(opts) {
    const loc = opts.location ?? globalThis.location;
    const home =
      loc && homeFromFrontPage(stripBase(loc.pathname), loc.search, loadRecord(), Date.now());
    setCameHome(Boolean(home));
    if (home) {
      const cut = home.indexOf('?');
      opts.location = {
        pathname: cut < 0 ? home : home.slice(0, cut),
        search: cut < 0 ? '' : home.slice(cut),
        hash: '',
      };
    }
    const { workers } = opts;
    if (workers) {
      opts.workers = (kind, index) => {
        const worker = workers(kind, index);
        if (kind === 'render') renderWorker = worker;
        return worker;
      };
    }
    return () => {
      renderWorker = undefined;
      setCameHome(false);
    };
  },
  apply(app) {
    if (!app.spec || app.address?.shared || isSharedRoutePath(globalThis.location?.pathname)) {
      return undefined;
    }
    let stopped = false;
    let controller: DayThreadController | undefined;
    let early: 'openFires' | 'openSeeds' | undefined;
    const doc = globalThis.document;
    const on = (what: 'openFires' | 'openSeeds', panel: string) => (ev: Event) => {
      if (ev.defaultPrevented || doc.querySelector(panel)) return;
      ev.preventDefault();
      if (controller) void controller[what]();
      else early = what;
    };
    const onFires = on('openFires', '.aw-signal-fires');
    const onSeeds = on('openSeeds', '.aw-seed-carrying');
    doc?.addEventListener('arcward:open-signal-fires', onFires);
    doc?.addEventListener('arcward:open-seed-carrying', onSeeds);
    mountLazyFlag(
      async () => {
        const [mod] = await Promise.all([import('../day-thread/boot.ts'), app.ringReady]);
        return mod;
      },
      ({ attachDayThread }) => {
        if (stopped) return;
        controller = attachDayThread(app, { openFiresPort });
        if (early) void controller[early]();
      },
      {
        isStopped: () => stopped,
        onError: (err: unknown) => obs.error(err, { source: 'day-thread-flag' }),
      },
    );
    return () => {
      stopped = true;
      doc?.removeEventListener('arcward:open-signal-fires', onFires);
      doc?.removeEventListener('arcward:open-seed-carrying', onSeeds);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
