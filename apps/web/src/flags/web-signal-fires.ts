// ?flags=signal-fires (task web-signal-fires, #4926, design 52): light a fire where you
// stand, feed it, and see your own fires in a short list and as warm points on the arch.
// Single-player: fires are saved in this browser only. The same flag name switches on the
// `signal-fires` render pass in the render worker; this file hands that worker a private
// MessagePort for the fires. Heavy code stays behind a dynamic import.
import type { SignalFiresController } from '../signal-fires/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const SIGNAL_FIRES_FLAG = 'signal-fires';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardSignalFiresPort' }],
} as const;

const flag: FeatureFlag = {
  name: SIGNAL_FIRES_FLAG,
  task: 'web-signal-fires',
  turnsOn:
    'Signal fires: light a fire where you stand, feed it, and see your fires in a list and as warm points on the arch (saved in this browser)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardSignalFiresPort');
    let stopped = false;
    let controller: SignalFiresController | undefined;
    void import('../signal-fires/boot.ts').then(
      ({ attachSignalFires }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSignalFires(app, { renderPort });
      },
      () => {
        // An optional feature: a failed load never stops the game.
        closeBootPortQuietly(renderPort);
      },
    );
    return () => {
      stopped = true;
      if (controller) controller.stop();
      else closeBootPortQuietly(renderPort);
      controller = undefined;
    };
  },
};

export default flag;
