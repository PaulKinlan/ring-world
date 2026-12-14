// ?flags=player-reports (task launch-player-reports, #5898; design 22 "Moderation of shared
// worlds"; docs/ops/moderation.md): a "Report" button on /w/<ring> shared worlds that sends a
// build, echo stone or the world's name to the moderators. It comes on with shared worlds (the
// `shared-edits` flag mounts it too) and mounts only on /w/ pages: solo /r/ pages load nothing.

import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { isSharedWorldPath as onSharedPath } from '../shared-world/pathname.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const PLAYER_REPORTS_FLAG = 'player-reports';

function onSharedWorld(): boolean {
  const path = typeof location !== 'undefined' ? location.pathname : '';
  return onSharedPath(path);
}

/**
 * Mounts the report panel on a `/w/` shared world. Called by this flag and by `shared-edits`
 * (shared worlds on), so reports come with shared worlds without another default-on flag
 * (the default-on ceiling, #5445). Returns the teardown; mounting twice is a no-op.
 */
export function mountPlayerReports(app: App): () => void {
  if (!onSharedWorld()) return () => {};
  let stopped = false;
  let stop: (() => void) | undefined;
  mountLazyFlag(
    () => import('../player-reports/boot.ts'),
    ({ attachPlayerReports }) => {
      if (!stopped) stop = attachPlayerReports(app).stop;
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
}

const flag: FeatureFlag = {
  name: PLAYER_REPORTS_FLAG,
  stage: 'opt-in',
  task: 'launch-player-reports',
  hub: {
    label: 'Player Reports',
    milestone: 'other',
    description: 'Report a build, echo stone or world name to the moderators (shared /w/ worlds).',
  },
  turnsOn:
    'A Report button on shared /w/ worlds: send a build, echo stone or the world name to the moderators',
  apply: (app) => mountPlayerReports(app),
};

export default flag;
