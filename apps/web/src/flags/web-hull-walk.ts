// ?flags=hull-walk (task web-hull-walk, design 60, idea G10): cycle out through an undercroft
// hatch, walk the underside of the ring, let go and be brought back by the tether, with the
// comfort settings respected. Everything heavy loads on demand.
import { obs } from '@arcward/obs';
import type { HullWalkController } from '../hull-walk/boot.ts';
import { HULL_WALK_FLAG } from '../hull-walk/types.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { HULL_WALK_FLAG };

const flag: FeatureFlag = {
  name: HULL_WALK_FLAG,
  task: 'web-hull-walk',
  turnsOn:
    'The hull walk: cycle out through an undercroft hatch, walk the underside on magnetic boots, and be reeled back by the tether (comfort grid and horizon respected)',
  apply(app) {
    let stopped = false;
    let ctrl: HullWalkController | undefined;
    if (!app.spec || typeof globalThis.document === 'undefined') {
      return () => {
        stopped = true;
      };
    }
    void import('../hull-walk/boot.ts').then(
      ({ attachHullWalk }) => {
        if (stopped) return;
        ctrl = attachHullWalk(app);
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { source: 'hull-walk-flag' });
      },
    );
    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
