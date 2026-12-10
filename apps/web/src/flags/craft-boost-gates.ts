// ?flags=craft-boost-gates (docs/tasks/feat-craft-boost-gates.md):
// Enables procedural airborne valley slalom boost rings (`CraftBoostGatesPass` + split HUD)
// behind a lazy import so default bare `/` boots add zero bytes and zero GPU/CPU cost.
import { defaultWorkers } from '../app.ts';
import {
  closePortQuietly,
  consumeCompanionRenderPort,
  registerCompanionRenderPort,
  standbyFlagUntilCraftOrFlight,
} from '../craft/companion-suite.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CRAFT_BOOST_GATES_FLAG = 'craft-boost-gates';

interface PendingBoostGateBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingBoostGateBoot[] = [];

const flag: FeatureFlag = {
  name: CRAFT_BOOST_GATES_FLAG,
  task: 'feat-craft-boost-gates',
  turnsOn:
    'Procedural airborne Flycycle & Ship valley boost-ring courses with live splits and CraftBoostGatesPass rendering',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingBoostGateBoot = {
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
            worker.postMessage({ __arcwardCraftBoostGatesPort: true, port: entry.port2 }, [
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
      registerCompanionRenderPort(app, 'craft-boost-gates', renderPort);
    }

    const releaseStandby = standbyFlagUntilCraftOrFlight(app, 'craft-boost-gates', {
      async loadAndAttach({ doc, win, isStopped }) {
        const port = consumeCompanionRenderPort(app, 'craft-boost-gates') ?? renderPort;
        renderPort = null;
        const { attachCraftBoostGates } = await import('../craft-boost-gates/boot.ts');
        if (isStopped()) {
          closePortQuietly(port);
          return null;
        }
        const ctrl = attachCraftBoostGates(app, {
          ...(doc ? { doc } : {}),
          ...(win ? { win } : {}),
          ...(port ? { renderPort: port } : {}),
        });
        return {
          setVisible(visible) {
            ctrl.setActive(visible);
          },
          stop() {
            ctrl.stop();
          },
        };
      },
    });

    return () => {
      releaseStandby();
      const orphan = consumeCompanionRenderPort(app, 'craft-boost-gates') ?? renderPort;
      renderPort = null;
      closePortQuietly(orphan);
    };
  },
};

export default flag;
