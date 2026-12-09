// ?flags=worldgen-notable-features: draws debug posts and score labels over notable
// features near the player so walking-scale density can be inspected on a live run.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export {
  clampFeatureLabelPos,
  computeBadgeRect,
  OVERLAY_Z_INDEX,
} from '../worldgen-notable-features/layout.ts';

let hostCanvas: HTMLCanvasElement | undefined;

const flag: FeatureFlag = {
  name: 'worldgen-notable-features',
  task: 'worldgen-notable-features',
  turnsOn: 'Debug post + score markers on notable features near the player',
  configure(opts) {
    hostCanvas = opts.canvas;
  },
  apply(app) {
    const preferredCanvas = hostCanvas;
    hostCanvas = undefined;
    if (!app.spec) return undefined;

    let stopped = false;
    let teardown: (() => void) | undefined;

    void import('../worldgen-notable-features/boot.ts')
      .then(({ attachNotableFeaturesOverlay }) => {
        if (stopped) return;
        teardown = attachNotableFeaturesOverlay(app, preferredCanvas);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: 'worldgen-notable-features' });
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
