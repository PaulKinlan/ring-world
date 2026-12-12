// ?flags=worldgen-notable-features: draws debug posts and score labels over notable
// features near the player so walking-scale density can be inspected on a live run.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type {
  NotableFeaturesOverlayHandle,
  NotableFeaturesPose,
} from '../worldgen-notable-features/boot.ts';
import { OVERLAY_Z_INDEX } from '../worldgen-notable-features/layout.ts';

export {
  clampFeatureLabelPos,
  computeBadgeRect,
  OVERLAY_Z_INDEX,
} from '../worldgen-notable-features/layout.ts';

let hostCanvas: HTMLCanvasElement | undefined;

const flag: FeatureFlag = {
  name: 'worldgen-notable-features',
  task: 'worldgen-notable-features',
  hub: {
    label: 'Notable Features Debug',
    milestone: 'm6-beyond-ring',
    description: 'Debug posts and score markers on nearby notable terrain features.',
  },
  turnsOn: 'Debug post + score markers on notable features near the player',
  configure(opts) {
    hostCanvas = opts.canvas;
  },
  apply(app) {
    const preferredCanvas = hostCanvas;
    hostCanvas = undefined;
    if (!app.spec || typeof document === 'undefined') return undefined;

    let stopped = false;
    let boot: NotableFeaturesOverlayHandle | undefined;
    let bufferedPose: NotableFeaturesPose | undefined;

    // Mount the lightweight overlay canvas and subscribe to `sim.on('view')` synchronously so
    // immediate post-apply assertions and early view frames are never missed while the boot chunk loads.
    const overlay = document.createElement('canvas');
    overlay.style.cssText = `position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:${OVERLAY_Z_INDEX};`;
    overlay.dataset.flag = 'worldgen-notable-features';
    const parent = preferredCanvas?.parentElement ?? document.body;
    parent.append(overlay);

    const unsubSim = app.sim?.on('view', (m) => {
      if (stopped) return;
      const pose: NotableFeaturesPose = { pos: m.pos, look: m.look };
      if (boot) boot.onViewPose(pose);
      else bufferedPose = pose;
    });

    void import('../worldgen-notable-features/boot.ts')
      .then(({ attachNotableFeaturesOverlay }) => {
        if (stopped) return;
        boot = attachNotableFeaturesOverlay(app, preferredCanvas, overlay, bufferedPose);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: 'worldgen-notable-features' });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      unsubSim?.();
      const active = boot;
      boot = undefined;
      active?.dispose();
      overlay.remove();
    };
  },
};

export default flag;
