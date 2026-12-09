// ?flags=surface-ruler (Refs #736, #1844):
// Interactive Ringworld geodesic surface survey tape computing ring-seam-safe distance,
// Rule-7 upward ground-curvature rise d^2 / (2*R), bearing, grade %, and walk/flycycle/ship
// ETAs with `#5106`-compliant UI and collision-free `Alt+Shift+D` toggle. Lazy-loaded so bare `/`
// pays zero bundle bytes and zero CPU/GPU cost.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SurfaceRulerController } from '../surface-ruler/boot.ts';

export const SURFACE_RULER_FLAG = 'surface-ruler';

const flag: FeatureFlag = {
  name: SURFACE_RULER_FLAG,
  task: 'feat-ring-surface-ruler',
  turnsOn:
    'Interactive Ringworld surface survey ruler, upward curvature rise d^2/(2R) & transit ETAs (Alt+Shift+D)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SurfaceRulerController | undefined;

    void import('../surface-ruler/boot.ts').then(
      ({ attachSurfaceRuler }) => {
        if (stopped) return;
        controller = attachSurfaceRuler(app);
      },
      (err) => {
        obs.error('flag.surface_ruler.load_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
