// ?flags=year-scrub (task web-year-scrub, #4950, design 59, idea G9): photo mode's drawer
// gains a year row. Turn its dial to see the view at another day of the year, play the
// year slowly, or save it as a short clip. A view only: no clock moves and nothing is
// saved. This file hands the render worker a private MessagePort for the season
// keyframes. Heavy code stays behind a dynamic import.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { YearScrubController } from '../year-scrub/boot.ts';

export const YEAR_SCRUB_FLAG = 'year-scrub';
const SEASON_LOOK_FLAG = 'season-look';

/**
 * Returns false when `season-look` is turned off via `?flags=no-season-look` / `-season-look`,
 * an umbrella opt-out (`no-living-ring`, `no-render-hifi`) without explicit `season-look`, or a
 * `lowStart` worker-flag resolution that dropped `season-look` (#5717).
 */
export function isSeasonLookPreviewAllowed(
  workerFlags: readonly string[] | undefined,
  addressFlags: readonly string[] | undefined,
): boolean {
  const addr = Array.isArray(addressFlags) ? addressFlags : [];
  if (addr.includes(`no-${SEASON_LOOK_FLAG}`) || addr.includes(`-${SEASON_LOOK_FLAG}`)) {
    return false;
  }
  const explicitOn = addr.includes(SEASON_LOOK_FLAG);
  if (
    !explicitOn &&
    (addr.includes('no-living-ring') ||
      addr.includes('-living-ring') ||
      addr.includes('no-render-hifi') ||
      addr.includes('-render-hifi'))
  ) {
    return false;
  }
  if (Array.isArray(workerFlags)) {
    return workerFlags.includes(SEASON_LOOK_FLAG) || explicitOn;
  }
  return true;
}

interface PendingBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  readonly workerFlags: readonly string[] | undefined;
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
  name: YEAR_SCRUB_FLAG,
  task: 'web-year-scrub',
  turnsOn:
    'Watch a year pass: a year dial in photo mode shows the view at any day of the year, plays the year, and saves it as a clip (a view only, no clock moves)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingBoot = {
      port1: channel?.port1 ?? null,
      port2: channel?.port2 ?? null,
      workerFlags: opts.workerFlags,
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
            worker.postMessage({ __arcwardYearScrubPort: true, port: entry.port2 }, [entry.port2]);
          } catch {
            // A test double that cannot take a port: the dial still turns, nothing is drawn.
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
    const seasonLookEnabled = isSeasonLookPreviewAllowed(entry?.workerFlags, app.address?.flags);
    let stopped = false;
    let controller: YearScrubController | undefined;
    void import('../year-scrub/boot.ts').then(
      ({ attachYearScrub }) => {
        if (stopped) {
          closeQuietly(renderPort);
          return;
        }
        controller = attachYearScrub(app, { renderPort, seasonLookEnabled });
      },
      () => {
        // An optional feature: a failed load never stops the game.
        closeQuietly(renderPort);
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
