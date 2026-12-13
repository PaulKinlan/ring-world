// ?flags=player-reports (task launch-player-reports, #5898; design 22 "Moderation of shared
// worlds"; docs/ops/moderation.md): a "Report" button on /w/<ring> shared worlds that sends a
// build, echo stone or the world's name to the moderators. On by default, but it mounts only on
// shared worlds: solo /r/ pages load nothing. Opt out with `?flags=no-player-reports`.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const PLAYER_REPORTS_FLAG = 'player-reports';

function onSharedWorld(): boolean {
  const path = typeof location !== 'undefined' ? location.pathname : '';
  return path === '/w' || path.startsWith('/w/');
}

const flag: FeatureFlag = {
  name: PLAYER_REPORTS_FLAG,
  stage: 'core',
  task: 'launch-player-reports',
  defaultEnabled: true,
  hub: {
    label: 'Player Reports',
    milestone: 'other',
    description: 'Report a build, echo stone or world name to the moderators (shared /w/ worlds).',
  },
  turnsOn:
    'A Report button on shared /w/ worlds: send a build, echo stone or the world name to the moderators',
  apply(app) {
    if (!onSharedWorld()) return undefined;
    let stopped = false;
    let stop: (() => void) | undefined;
    mountLazyFlag(
      () => import('../player-reports/boot.ts'),
      ({ attachPlayerReports }) => {
        if (stopped) return;
        stop = attachPlayerReports(app).stop;
      },
      {
        isStopped: () => stopped,
        onError: (err: unknown) => obs.error(err, { source: 'player-reports-flag' }),
      },
    );
    return () => {
      stopped = true;
      stop?.();
      stop = undefined;
    };
  },
};

export default flag;
