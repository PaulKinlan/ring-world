// ?flags=craft-sonic-cone (Refs #2787):
// Enables procedural 3D Mach vapor condensation cones & glowing afterburner shock diamonds
// (`CraftSonicConePass`, order 347) driven by live craft telemetry behind a lazy import so
// bare `/` boots incur zero extra cold-boot JS or GPU cost.
import { obs } from '@arcward/obs';
import type { CraftSonicConeController } from '../craft-sonic-cone/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const CRAFT_SONIC_CONE_FLAG = 'craft-sonic-cone';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardCraftSonicConePort' }],
} as const;

const flag: FeatureFlag = {
  name: CRAFT_SONIC_CONE_FLAG,
  task: 'feat-render-craft-sonic-cone',
  hub: {
    label: 'Craft Sonic Cone',
    milestone: 'other',
    description:
      'Transonic vapor condensation cone & shock shimmer forming around craft approaching Mach 1.',
  },
  turnsOn:
    'Procedural 3D Mach vapor condensation cones & glowing afterburner shock diamonds on boosting craft',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardCraftSonicConePort');

    let stopped = false;
    let controller: CraftSonicConeController | undefined;

    void import('../craft-sonic-cone/boot.ts')
      .then(({ attachCraftSonicCone }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachCraftSonicCone(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.craft-sonic-cone.boot' });
        closeBootPortQuietly(renderPort);
      });

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
