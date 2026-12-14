// ?flags=lore-decoder (task web-lore-decoder-flag, Wave M4-D, #1353, #1801):
// Hydrates ring-deterministic builder history, 24 glyph concepts, local site inscriptions,
// and a dedicated MessagePort bridge into `InscriptionPass` behind a dynamic `import()` so
// default `/` pages pay zero bundle bytes, zero worker overhead, and zero CPU cost.
import { defaultWorkers } from '../app.ts';
import type { LoreDecoderController } from '../lore-decoder/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag gating builders' script decoder & site inscription scanning. */
export const LORE_DECODER_FLAG = 'lore-decoder';
const LORE_INSCRIPTIONS_PORT_FLAG = '__arcwardLoreInscriptionsPort';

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
  name: LORE_DECODER_FLAG,
  defaults: { group: 'world-objects', order: 8 },
  task: 'web-lore-decoder-flag',
  hub: {
    label: 'Lore Decoder',
    milestone: 'm4-transit-lore-building',
    description: 'Builders cipher decoder, carved SDF inscriptions & cross-ring log (Shift+L).',
  },
  turnsOn: "Builders' script decoder panel, ring history, and site inscription study (Shift+L)",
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
          worker.postMessage({ [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: entry.port2 }, [
            entry.port2,
          ]);
        } catch {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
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
    let controller: LoreDecoderController | undefined;

    mountLazyFlag(
      () => import('../lore-decoder/boot.ts'),
      ({ attachLoreDecoder }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachLoreDecoder(app, { renderPort, deferInitialScan: true });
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
      if (!controller && renderPort) closePortQuietly(renderPort);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
