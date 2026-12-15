// ?flags=craft-ghost (Refs #331, #1115):
// Enables Flycycle / Ship 10 Hz flight trajectory recording, Personal-Best / Ring-Champion
// ghost replay, live +/- split-delta pill, and holographic CraftGhostPass rendering behind a
// lazy import so default bare `/` boots incur zero bundle cost and zero GPU overhead.
import { obs } from '@arcward/obs';
import type { CraftGhostController } from '../craft-ghost/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const CRAFT_GHOST_FLAG = 'craft-ghost';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardCraftGhostPort' }],
} as const;

const flag: FeatureFlag = {
  name: CRAFT_GHOST_FLAG,
  task: 'ui-craft',
  turnsOn:
    'Personal-Best & Ring-Champion ghost telemetry replay with live split-delta HUD and holographic wake beacon (Shift+R)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardCraftGhostPort');

    let stopped = false;
    let controller: CraftGhostController | undefined;

    void import('../craft-ghost/boot.ts')
      .then(({ attachCraftGhost }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachCraftGhost(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        try {
          obs.error(err, { kind: 'craft_ghost.load' });
        } catch {
          // Isolate telemetry errors during flag load failure.
        }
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
