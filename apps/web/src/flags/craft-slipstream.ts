// ?flags=craft-slipstream (Refs #736):
// Enables curved wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle and Ship
// behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+S).
import { defaultWorkers } from '../app.ts';
import {
  closePortQuietly,
  consumeCompanionRenderPort,
  registerCompanionRenderPort,
  standbyFlagUntilCraftOrFlight,
} from '../craft/companion-suite.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CRAFT_SLIPSTREAM_FLAG = 'craft-slipstream';

interface PendingSlipstreamBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSlipstreamBoot[] = [];

const flag: FeatureFlag = {
  name: CRAFT_SLIPSTREAM_FLAG,
  task: 'ui-craft',
  turnsOn:
    'Wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle & Personal Ship (Alt+Shift+S)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSlipstreamBoot = {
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
            worker.postMessage({ __arcwardCraftSlipstreamPort: true, port: entry.port2 }, [
              entry.port2,
            ]);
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
    if (renderPort) {
      registerCompanionRenderPort(app, 'craft-slipstream', renderPort);
    }

    const releaseStandby = standbyFlagUntilCraftOrFlight(app, 'craft-slipstream', {
      async loadAndAttach({ doc, win, isStopped }) {
        const port = consumeCompanionRenderPort(app, 'craft-slipstream') ?? renderPort;
        renderPort = null;
        const { attachCraftSlipstream } = await import('../craft-slipstream/boot.ts');
        if (isStopped()) {
          closePortQuietly(port);
          return null;
        }
        const ctrl = attachCraftSlipstream(app, {
          ...(doc ? { doc } : {}),
          ...(win ? { win } : {}),
          ...(port ? { renderPort: port } : {}),
        });
        return {
          setVisible(visible) {
            ctrl.setVisible(visible);
          },
          stop() {
            ctrl.stop();
          },
        };
      },
    });

    return () => {
      releaseStandby();
      const orphan = consumeCompanionRenderPort(app, 'craft-slipstream') ?? renderPort;
      renderPort = null;
      closePortQuietly(orphan);
    };
  },
};

export default flag;
