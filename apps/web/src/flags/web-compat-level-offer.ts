// web-compat-level-offer (#7360, idea W10, design 50, decision
// 2026-12-20-build-a-compatibility-level): `?flags=compat-level`, off by default until Paul
// has seen it. When full WebGPU fails and the browser has only a compatibility-mode
// adapter, the `compat-request` watcher (on by default, and allowed to run after a render
// failure) reloads the page once with the render flag `compat-level-render`, which starts the
// renderer at the compatibility level. On that page this flag says, after the first frame,
// that the picture is a simpler one, links to the help page and records
// `web.gpu.compat_level`. Without the flag the help panel says what it said before.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

const flag: FeatureFlag = {
  name: 'compat-level',
  task: 'web-compat-level-offer',
  stage: 'experimental',
  ownerIssue: 7360,
  turnsOn:
    'starting the game with a simpler picture when this browser offers only the basic (compatibility) kind of WebGPU, with a short note saying so',
  apply(app) {
    if (typeof location === 'undefined') return;
    let stopped = false;
    let teardown: (() => void) | undefined;

    mountLazyFlag(
      () =>
        Promise.all([
          import('../compat-request/level.ts'),
          import('../compat-request/level-note.ts'),
        ]),
      ([{ compatLevelState }, { startCompatLevelNote }]) => {
        if (stopped || !compatLevelState(location.search).already) return;
        teardown = startCompatLevelNote({ obs, drawn: app.firstFrame });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'compat-level-flag' });
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
    };
  },
};

export default flag;
