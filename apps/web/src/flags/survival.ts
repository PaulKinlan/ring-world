// ?flags=survival (Wave 20 / Wave 50 M5 Survival in the page, #1379, #5967):
// Lazy-loads the opt-in survival vitals, camps, blackout & HUD bridge only when `?flags=survival`
// is enabled so Explore mode pays zero startup bytes and zero runtime ticks.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SurvivalBridgeController } from '../survival/boot.ts';

/** Canonical flag name matching `SIM_SURVIVAL_FLAG` / `INVENTORY_FLAG`. */
export const SURVIVAL_FLAG = 'survival';

interface PendingSurvivalBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSurvivalBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SURVIVAL_FLAG,
  task: 'web-survival-flag',
  hub: {
    label: 'Survival & Inventory',
    milestone: 'm5-survival-inventory',
    description:
      'Camps, dropped pack recovery, check-yourself vitals, frost/vignette cues, and survival ladder.',
  },
  turnsOn:
    'Opt-in survival vitals, camps, blackout recovery, danger ratings, and pack HUD (KeyB / Alt+Shift+V)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSurvivalBoot = {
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
            worker.postMessage({ __arcwardSurvivalPort: true, port: entry.port2 }, [entry.port2]);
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
    if (!app.spec) return undefined;
    const pending = pendingBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: SurvivalBridgeController | undefined;

    void import('../survival/boot.ts').then(
      ({ attachSurvivalBridge }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachSurvivalBridge(app, ...(renderPort ? [{ renderPort }] : []));
      },
      () => {
        closePortQuietly(renderPort);
      },
    );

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
