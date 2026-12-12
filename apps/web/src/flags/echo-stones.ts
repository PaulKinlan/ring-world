// ?flags=echo-stones (task audio-echo-stones, #193 / #1720):
// Enables procedural Resonance Echo-Stones with 4 resonant timbres × 6 harmonic cadences,
// closed Tier 1 builder-phrase captions, strict press-to-play default (opt-in auto-play),
// directional visual cues, private per-ring OPFS/IDB persistence, KeyN composer modal, and
// 3D WebGPU resonance monoliths + pulse rings synced over a private render MessagePort.
// Heavy code stays behind a dynamic import so default pages add zero bytes, CPU, and GPU work.
import { defaultWorkers } from '../app.ts';
import type { EchoStonesController } from '../echo-stones/boot.ts';
import type { EchoStonesRenderRelay } from '../echo-stones/render-relay.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const ECHO_STONES_FLAG = 'echo-stones';

interface PendingRenderPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingRenderPort[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: ECHO_STONES_FLAG,
  defaults: { group: 'world-objects', order: 2 },
  task: 'audio-echo-stones',
  hub: {
    label: 'Echo Stones',
    milestone: 'm4-transit-lore-building',
    description: 'Procedural resonance Echo-Stones with harmonic motifs & captions (KeyN).',
  },
  turnsOn:
    'Procedural Resonance Echo-Stones with 3D WebGPU monoliths, harmonic motifs, Tier 1 captions, press-to-play default, and OPFS persistence (KeyN)',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingRenderPort = {
      port1: channel.port1,
      port2: channel.port2,
      port2Transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.port2Transferred) {
        entry.port2Transferred = true;
        try {
          worker.postMessage({ __arcwardEchoStonesPort: true, port: entry.port2 }, [entry.port2]);
        } catch {
          // Fallback cleanly if a test double worker does not support transferables.
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) {
        closePortQuietly(entry.port1);
      }
      if (!entry.port2Transferred) {
        closePortQuietly(entry.port2);
      }
    };
  },
  apply(app) {
    if (!app.spec) return undefined;
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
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
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        relay = attachEchoStonesRenderRelay(app, { renderPort });
        controller = attachEchoStones(app, { showTrigger: explicit });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          if (renderPort) closePortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      },
    );

    return () => {
      stopped = true;
      if (relay) {
        relay.stop();
        relay = undefined;
      } else if (renderPort) {
        closePortQuietly(renderPort);
      }
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
