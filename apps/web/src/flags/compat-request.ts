// web-compat-request (#4918, idea W10, design 50): on by default (Paul, 2026-12-11,
// decision `2026-12-11-compat-request-on-by-default`); `?flags=no-compat-request` turns it
// off. When the browser will not give the game a full WebGPU adapter or device, the page asks whether a
// compatibility-mode adapter exists, records the answer (`web.gpu.compat_only`,
// `web.gpu.compat`) and says so on the troubleshooting panel. It draws nothing in
// compatibility mode, and does nothing at all on a machine where the renderer starts.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'compat-request',
  task: 'web-compat-request',
  defaultEnabled: true,
  turnsOn:
    'a check, only after full WebGPU has failed, of whether this machine could run the simpler compatibility kind of WebGPU; the answer is recorded and the help panel says so',
  apply(app) {
    let stopped = false;
    let teardown: (() => void) | undefined;

    void import('../compat-request/watch.ts')
      .then(({ watchCompat }) => {
        if (stopped) return;
        teardown = watchCompat({ obs, render: app.render, drawn: app.firstFrame });
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { source: 'compat-request-flag' });
      });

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
