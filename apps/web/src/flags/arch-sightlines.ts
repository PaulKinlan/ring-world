// ?flags=arch-sightlines (issue #297): lightweight, toggleable (`O`) overlay projecting
// overhead ring-arch landmark ticks (`±45°`, `±90°`, `180°` Antipode, `±135°`), crosshair
// gaze arch identification, and shadow-square eclipse edge sightlines + live countdown.
// Heavy geometry and canvas code stays behind a dynamic import so default page load is untouched.
import type { FeatureFlag } from '../skeleton/flags.ts';

let configuredCanvas: HTMLCanvasElement | undefined;

const flag: FeatureFlag = {
  name: 'arch-sightlines',
  task: 'arch-sightlines',
  hub: {
    label: 'Arch Sightlines',
    milestone: 'm2-craft-audio',
    description: 'Overhead ring-arch landmark callouts, gaze readout & shadow sightlines (KeyO).',
  },
  turnsOn: 'Overhead ring-arch landmark callouts, gaze readout, and shadow-square sightlines (O)',
  configure(opts) {
    configuredCanvas = opts.canvas;
  },
  apply(app) {
    const preferredCanvas = configuredCanvas;
    configuredCanvas = undefined;
    const search = globalThis.location?.search ?? '';
    if (new URLSearchParams(search).get('benchShot') === '1') {
      return undefined;
    }
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../arch-sightlines/boot.ts').then(
      ({ attachArchSightlines }) => {
        if (stopped) return;
        detach = attachArchSightlines(app, preferredCanvas);
      },
      () => {
        // Sightlines overlay is optional; dynamic load failure never blocks rendering.
      },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
