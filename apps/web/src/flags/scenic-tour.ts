// ?flags=scenic-tour — Cinematic Guided Scenic Flyover & Habitat Tour.
// Cold-boot-diet safe: zero static value imports of heavy workspace packages; auto-discovered
// by `#2328` Flag Hub and loads lazily only when `?flags=scenic-tour` is enabled.
import type { ScenicTourController } from '../scenic-tour/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SCENIC_TOUR_FLAG = 'scenic-tour';

const flag: FeatureFlag = {
  name: SCENIC_TOUR_FLAG,
  task: 'scenic-tour-flyover',
  hub: {
    label: 'Scenic Tour',
    milestone: 'other',
    description:
      'Scenic Tour v3: O’Neill cylinder interior flythrough & pluggable world-generator spline tours with instant player take-over (Alt+Shift+U).',
  },
  turnsOn:
    'Cinematic 5-stop guided scenic flyover for Ringworlds & O’Neill Cylinders with instant player take-over (Alt+Shift+U)',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let controller: ScenicTourController | undefined;

    void import('../scenic-tour/boot.ts').then(
      ({ attachScenicTour }) => {
        if (stopped) return;
        controller = attachScenicTour(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;
