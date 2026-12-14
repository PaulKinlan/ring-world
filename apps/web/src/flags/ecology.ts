// ?flags=ecology (follow-up integration for `worldgen-ecology-grid` & `render-ecology`, #537 / #1261 / #1807):
// Activates the whole-ring coarse ecology simulation, transfers a dedicated MessagePort into
// `workers/render.ts` to drive `EcologyPass`, and lazy-loads the collapsible Ecological Field
// Readout HUD (Shift+E) so default pages pay zero bundle bytes, zero worker overhead, and zero GPU draws.
import type { EcologyHudController } from '../ecology/boot.ts';
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical flag name matching `ECOLOGY_FLAG` in `@arcward/worldgen`. */
export const ECOLOGY_FLAG = 'ecology';
/** Matches `ECOLOGY_PORT_FLAG` in `../ecology/render-bridge.ts` (inlined to keep the render bridge lazy). */
const ECOLOGY_PORT_FLAG = '__arcwardEcologyPort';

const flag: FeatureFlag = {
  name: ECOLOGY_FLAG,
  defaults: { group: 'living-ring', order: 1 },
  task: 'worldgen-ecology-grid',
  bootPorts: [{ worker: 'render', token: ECOLOGY_PORT_FLAG }],
  hub: {
    label: 'Ecology',
    milestone: 'm3-living-ring',
    description:
      'Whole-ring seasonal vitality render bridge, pollen haze & Field Readout (Shift+E).',
  },
  turnsOn:
    'Whole-ring seasonal ecology simulation, GPU pollen/spore field pass, and Field Readout HUD (Shift+E)',
  apply(app) {
    let renderPort = claimBootPort(app, ECOLOGY_PORT_FLAG);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: EcologyHudController | undefined;

    mountLazyFlag(
      () => import('../ecology/boot.ts'),
      ({ attachEcologyHud }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachEcologyHud(app, {
          renderPort,
          // On by default since 2026-12-11: the panel stays closed until its hotkey
          // unless the link names the flag.
          initialVisible: isExplicitFlag(app, flag.name),
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      const hadController = controller !== undefined;
      controller?.stop();
      controller = undefined;
      if (!hadController) {
        closeBootPortQuietly(renderPort);
      }
      renderPort = null;
    };
  },
};

export default flag;
