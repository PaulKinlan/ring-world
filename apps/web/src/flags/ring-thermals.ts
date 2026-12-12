// ?flags=ring-thermals (task sim-ring-thermals, Refs #173, #4765):
// Explicit `?flags=ring-thermals` loads eagerly; bare `/` defers until KeyL, flight mode, sky spawn, or climbing aloft.
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RING_THERMALS_FLAG = 'ring-thermals';

const flag: FeatureFlag = {
  name: RING_THERMALS_FLAG,
  task: 'sim-ring-thermals',
  hub: {
    label: 'Ring Thermals',
    milestone: 'm3-living-ring',
    description: 'Spin-driven thermal updrafts, spire uplifts & variometer HUD (KeyL).',
  },
  defaultEnabled: true,
  turnsOn:
    'Ringworld thermal physics (terminator surfing, spire uplifts, rim cascades) and lift-variometer HUD (KeyL)',
  apply(app: App) {
    if (!app.spec) return undefined;
    let stopped = false;
    let dispose: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(RING_THERMALS_FLAG);

    if (explicit) {
      void import('../thermals/boot.ts').then(
        ({ attachRingThermals }) => {
          if (stopped) return;
          const ctrl = attachRingThermals(app, { progressiveInit: true });
          dispose = () => ctrl.stop();
        },
        () => {
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    } else {
      void import('../thermals/stub.ts').then(
        ({ attachRingThermalsStub }) => {
          if (stopped) return;
          dispose = attachRingThermalsStub(app);
        },
        () => {
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    }

    return () => {
      if (stopped) return;
      stopped = true;
      dispose?.();
      dispose = undefined;
    };
  },
};

export default flag;
