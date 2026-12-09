// ?flags=chord-arc (Lens 2 #4a):
// Enables the 3D Ringworld Chord-Drive Ballistic Arc Ribbon Pass (`ChordArcPass`, order 348)
// behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+C toggles).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { ChordArcController } from '../chord-arc/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CHORD_ARC_FLAG = 'chord-arc';

interface PendingChordArcBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingChordArcBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: CHORD_ARC_FLAG,
  task: 'render-chord-arc',
  turnsOn:
    '3D luminous ballistic chord-drive trajectory ribbon, apex beacon & landing target ring (Alt+Shift+C)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingChordArcBoot = {
      port1: channel ? channel.port1 : null,
      port2: channel ? channel.port2 : null,
      port2Transferred: false,
      claimed: false,
    };
    pendingBoots.push(entry);

    if (channel) {
      const baseWorkers = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = baseWorkers(kind, index);
        if (kind === 'render' && !entry.port2Transferred && entry.port2) {
          entry.port2Transferred = true;
          try {
            worker.postMessage({ __arcwardChordArcPort: true, port: entry.port2 }, [entry.port2]);
          } catch {
            closePortQuietly(entry.port2);
          }
        }
        return worker;
      };
    }

    return () => {
      const idx = pendingBoots.indexOf(entry);
      if (idx >= 0) pendingBoots.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app) {
    const pending = pendingBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: ChordArcController | undefined;

    void import('../chord-arc/boot.ts')
      .then(({ attachChordArc }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachChordArc(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.chord-arc.boot' });
        closePortQuietly(renderPort);
      });

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
