// ?flags=shader-debug: mounts the interactive shader-debug mode switcher, pixel depth/normal
// probe overlay, and side-by-side GPU pass budget bar (#265).
// Heavy overlay code loads dynamically so unflagged sessions pay zero main-bundle cost.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

let hostCanvas: HTMLCanvasElement | undefined;

const flag: FeatureFlag = {
  name: 'shader-debug',
  task: 'shader-debug',
  hub: {
    label: 'Shader Debug',
    milestone: 'm6-beyond-ring',
    description: 'Interactive render debug pass pill (1-4), pixel probe & GPU budget strip.',
  },
  turnsOn:
    'Interactive shader-debug mode pill (1-4), pixel depth/normal probe, and GPU budget strip',
  configure(opts) {
    hostCanvas = opts.canvas;
  },
  apply(app) {
    const preferredCanvas = hostCanvas;
    hostCanvas = undefined;
    let stopped = false;
    let teardown: (() => void) | undefined;

    void import('../integration/shader-debug-overlay.ts')
      .then(({ mountShaderDebugOverlay }) => {
        if (stopped) return;
        teardown = mountShaderDebugOverlay({
          app,
          canvas: preferredCanvas ?? document.querySelector('canvas') ?? undefined,
        });
      })
      .catch((err) => {
        obs.error(err, { kind: 'flag.apply', flag: 'shader-debug' });
      });

    return () => {
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
    };
  },
};

export default flag;
