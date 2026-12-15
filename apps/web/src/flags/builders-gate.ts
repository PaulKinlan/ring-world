// ?flags=builders-gate (Refs #1394, Refs #2219):
// Enables the M6 Builders' Inter-Ring Jump Gate & Wormhole Portal render pass
// (`BuildersGatePass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { BuildersGateController } from '../builders-gate/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const BUILDERS_GATE_FLAG = 'builders-gate';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardBuildersGatePort' }],
} as const;

const flag: FeatureFlag = {
  name: BUILDERS_GATE_FLAG,
  task: 'feat-render-builders-gate',
  turnsOn: "M6 Builders' Inter-Ring Jump Gate & gravitational-lensed wormhole portal overhead",
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardBuildersGatePort');

    let stopped = false;
    let controller: BuildersGateController | undefined;

    void import('../builders-gate/boot.ts')
      .then(({ attachBuildersGate }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachBuildersGate(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.builders-gate.boot' });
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
