// ?flags=echo-stones (task audio-echo-stones, #193 / #1720):
// Enables procedural Resonance Echo-Stones with 4 resonant timbres × 6 harmonic cadences,
// closed Tier 1 builder-phrase captions, strict press-to-play default (opt-in auto-play),
// directional visual cues, private per-ring OPFS/IDB persistence, KeyN composer modal, and
// 3D WebGPU resonance monoliths + pulse rings synced over a private render MessagePort.
// Heavy code stays behind a dynamic import so default pages add zero bytes, CPU, and GPU work.
import type { EchoStonesController } from '../echo-stones/boot.ts';
import type { EchoStonesRenderRelay } from '../echo-stones/render-relay.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const ECHO_STONES_FLAG = 'echo-stones';

const ECHO_STONES_PORT_TOKEN = '__arcwardEchoStonesPort';

const flag: FeatureFlag = {
  name: ECHO_STONES_FLAG,
  defaults: { group: 'world-objects', order: 2 },
  task: 'audio-echo-stones',
  bootPorts: [{ worker: 'render', token: ECHO_STONES_PORT_TOKEN }],
  hub: {
    label: 'Echo Stones',
    milestone: 'm4-transit-lore-building',
    description: 'Procedural resonance Echo-Stones with harmonic motifs & captions (KeyN).',
  },
  turnsOn:
    'Procedural Resonance Echo-Stones with 3D WebGPU monoliths, harmonic motifs, Tier 1 captions, press-to-play default, and OPFS persistence (KeyN)',
  apply(app) {
    const renderPort = claimBootPort(app, ECHO_STONES_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let relay: EchoStonesRenderRelay | undefined;
    let controller: EchoStonesController | undefined;

    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(ECHO_STONES_FLAG);

    mountLazyFlag(
      () =>
        Promise.all([import('../echo-stones/boot.ts'), import('../echo-stones/render-relay.ts')]),
      ([{ attachEchoStones }, { attachEchoStonesRenderRelay }]) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        relay = attachEchoStonesRenderRelay(app, { renderPort });
        controller = attachEchoStones(app, { showTrigger: explicit });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      },
    );

    return () => {
      stopped = true;
      if (relay) {
        relay.stop();
        relay = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
