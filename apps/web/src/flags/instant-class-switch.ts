// ?flags=instant-class-switch (task instant-class-switch, #179):
// Enables live in-place ring class switching via 1-9 hotkeys or the ring-picker dropdown
// with "Keep view" checked, keeping (h - groundH, yaw, pitch, dayFraction) intact and
// updating ?class= without reloading the page. Lazy-imports the swap controller so initial
// boot chunk size stays unchanged when this flag is off.
import { obs } from '@arcward/obs';
import { registerInstantClassSwitch } from '../instant-class-switch/bridge.ts';
import type { SwapController } from '../instant-class-switch/swap.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const INSTANT_CLASS_SWITCH_FLAG = 'instant-class-switch';

const flag: FeatureFlag = {
  name: INSTANT_CLASS_SWITCH_FLAG,
  task: 'instant-class-switch',
  hub: {
    label: 'Instant Class Switch',
    milestone: 'm5-survival-inventory',
    description: 'Hot-swap ring classes (1-9) or Keep view preserving elevation & look.',
  },
  defaultEnabled: true,
  turnsOn:
    'Hot-swap ring classes in place via 1-9 or Keep view preserving elevation, look, and time',
  apply(app) {
    let stopped = false;
    let controllerPromise: Promise<SwapController> | undefined;
    let controller: SwapController | undefined;

    const getController = () => {
      if (!controllerPromise) {
        const pending = import('../instant-class-switch/swap.ts').then(
          ({ createSwapController }) => {
            const ctrl = createSwapController(app);
            if (stopped) ctrl.stop();
            else controller = ctrl;
            return ctrl;
          },
          (err) => {
            if (controllerPromise === pending) controllerPromise = undefined;
            throw err;
          },
        );
        controllerPromise = pending;
      }
      return controllerPromise;
    };

    const unregister = registerInstantClassSwitch(app, (ringClass, opts) => {
      if (stopped) return;
      void getController()
        .then((ctrl) => {
          if (!stopped) return ctrl.swap(ringClass, opts);
        })
        .catch((err) => {
          if (!stopped) obs.error(err, { kind: 'flag.apply', flag: INSTANT_CLASS_SWITCH_FLAG });
        });
    });

    return () => {
      stopped = true;
      unregister();
      controller?.stop();
    };
  },
};

export default flag;
