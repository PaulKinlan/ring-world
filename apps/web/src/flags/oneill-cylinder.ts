// ?flags=oneill-cylinder (#2219 Option A):
// Lazy O'Neill cylinder habitat switcher (Closed Cylinder, Deep Cylinder, Topopolis, Open Ring)
// using closed analytic end-cap discs in SkyPass & HifiSkyPass (`ends: 'caps'`). Auto-discovered by Flag Hub (#2328).
// Inlines the flag constant to avoid eagerly pulling `@arcward/render` into the cold-boot chunk.
import type { OneillCylinderController } from '../oneill-cylinder/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ONEILL_CYLINDER_FLAG = 'oneill-cylinder';

let capturedInitialSearch: string | undefined;

const flag: FeatureFlag = {
  name: ONEILL_CYLINDER_FLAG,
  task: 'oneill-cylinder-renderer',
  hub: {
    label: 'Oneill Cylinder',
    milestone: 'other',
    description:
      'Closed O’Neill habitat cylinder end-caps, Option B 3+3 window bands, axial microgravity & mirrored solar vistas.',
  },
  turnsOn:
    'O’Neill cylinder Option A closed end-cap renderer & preset switcher (Closed Cylinder, Deep Cylinder)',
  configure(opts) {
    capturedInitialSearch = opts.location?.search ?? globalThis.location?.search ?? '';
  },
  apply(app) {
    let stopped = false;
    let controller: OneillCylinderController | undefined;
    const search = capturedInitialSearch ?? globalThis.location?.search ?? '';

    void import('../oneill-cylinder/boot.ts').then(
      ({ attachOneillCylinder }) => {
        if (stopped) return;
        controller = attachOneillCylinder(app, { search });
      },
      () => {
        // Optional feature flag: dynamic load failure never interrupts boot.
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
