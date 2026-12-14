// ?flags=digging (task m2-digging-mesh, #516): lazily enables live M2 interactive terrain
// digging, OPFS per-ring edit-log persistence, and zero-`@arcward/core` MessagePort chunk sync
// into `DiggingPass` via a dynamic `import()` so bare `/` startup pays 0 B and 0 CPU.
import type { App } from '../app.ts';
import type { DiggingController } from '../digging/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag gating live M2 interactive terrain digging. */
export const DIGGING_FLAG = 'digging';

const DIGGING_RENDER_PORT_TOKEN = '__arcwardDiggingRenderPort';
const DIGGING_SIM_PORT_TOKEN = '__arcwardDiggingSimPort';

const flag: FeatureFlag = {
  name: DIGGING_FLAG,
  defaults: { group: 'bare-root-lazy', order: 1 },
  task: 'm2-digging-mesh',
  bootPorts: [
    { worker: 'render', token: DIGGING_RENDER_PORT_TOKEN },
    { worker: 'sim', token: DIGGING_SIM_PORT_TOKEN },
  ],
  hub: {
    label: 'Digging',
    milestone: 'm2-craft-audio',
    description:
      'Smooth Surface Nets terrain excavation, core sampling & OPFS edit persistence (Q carve/apply, Shift+Q HUD).',
  },
  turnsOn:
    'Live M2 interactive terrain digging, OPFS edit-log persistence, and DiggingPass mesh sync (Q carve/apply, Shift+Q HUD)',
  apply(app: App) {
    const renderPort = claimBootPort(app, DIGGING_RENDER_PORT_TOKEN);
    const simPort = claimBootPort(app, DIGGING_SIM_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      closeBootPortQuietly(simPort);
      return undefined;
    }

    let stopped = false;
    let controller: DiggingController | undefined;

    mountLazyFlag(
      () => import('../digging/boot.ts'),
      ({ attachDiggingBridge }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          closeBootPortQuietly(simPort);
          return;
        }
        controller = attachDiggingBridge(app, { renderPort, simPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          closeBootPortQuietly(simPort);
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
        closeBootPortQuietly(simPort);
      }
    };
  },
};

export default flag;
