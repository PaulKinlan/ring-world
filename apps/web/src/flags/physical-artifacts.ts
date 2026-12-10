import { obs } from '@arcward/obs';
import { type App, defaultWorkers } from '../app.ts';
import type { PhysicalArtifactsRenderController } from '../artifacts/render-sync.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Query flag activating river bottles and procedural wind chimes (`?flags=physical-artifacts`, #194). */
export const PHYSICAL_ARTIFACTS_FLAG = 'physical-artifacts';

export interface PhysicalArtifactsController {
  stop(): void;
}

interface PendingPhysicalArtifactsRenderBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

let initialSearch: string | undefined;
const pendingRenderBoots: PendingPhysicalArtifactsRenderBoot[] = [];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function closePortQuietly(port: MessagePort | null | undefined): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: PHYSICAL_ARTIFACTS_FLAG,
  task: 'physical-artifacts',
  turnsOn:
    'Deterministic river bottles and procedural wind chimes with OPFS persistence, 3D WebGPU pass, and spatial chime audio (KeyY)',
  configure(opts) {
    if (!isPlainRecord(opts)) return undefined;
    // Capture query string before startApp() URL-sync replaceState strips ?artifact= tokens.
    let loc: Location | undefined;
    try {
      loc = (opts.location ?? globalThis.location) as Location | undefined;
    } catch {
      loc = undefined;
    }
    initialSearch = typeof loc?.search === 'string' ? loc.search : undefined;
    let channel: MessageChannel | null = null;
    if (typeof MessageChannel === 'function') {
      try {
        channel = new MessageChannel();
      } catch {
        channel = null;
      }
    }
    const entry: PendingPhysicalArtifactsRenderBoot = {
      port1: channel ? channel.port1 : null,
      port2: channel ? channel.port2 : null,
      port2Transferred: false,
      claimed: false,
    };
    pendingRenderBoots.push(entry);

    if (channel) {
      const baseWorkers = typeof opts.workers === 'function' ? opts.workers : defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = baseWorkers(kind, index);
        if (kind === 'render' && !entry.port2Transferred && entry.port2) {
          entry.port2Transferred = true;
          if (worker && typeof worker.postMessage === 'function') {
            try {
              worker.postMessage({ __arcwardPhysicalArtifactsPort: true, port: entry.port2 }, [
                entry.port2,
              ]);
            } catch {
              closePortQuietly(entry.port2);
            }
          } else {
            closePortQuietly(entry.port2);
          }
        }
        return worker;
      };
    }

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      const idx = pendingRenderBoots.indexOf(entry);
      if (idx >= 0) pendingRenderBoots.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app: App) {
    const capturedSearch = initialSearch;
    initialSearch = undefined;
    const pending = pendingRenderBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }
    if (!isPlainRecord(app) || !isPlainRecord(app.spec)) {
      closePortQuietly(renderPort);
      if (pending && !pending.port2Transferred) {
        closePortQuietly(pending.port2);
      }
      return undefined;
    }
    let stopped = false;
    let controller: PhysicalArtifactsController | undefined;
    let renderController: PhysicalArtifactsRenderController | undefined;

    void import('../artifacts/boot.ts').then(
      ({ attachPhysicalArtifacts }) => {
        if (stopped) return;
        try {
          controller = attachPhysicalArtifacts(
            app,
            capturedSearch !== undefined ? { search: capturedSearch } : undefined,
          );
        } catch {
          return;
        }
        if (stopped && controller) {
          const active = controller;
          controller = undefined;
          try {
            active.stop();
          } catch {
            // Ignore late re-entrant teardown failure.
          }
        }
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    void import('../artifacts/render-sync.ts')
      .then(({ attachPhysicalArtifactsRenderSync }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        renderController = attachPhysicalArtifactsRenderSync(
          app,
          ...(renderPort ? [{ renderPort }] : []),
        );
        if (stopped && renderController) {
          const active = renderController;
          renderController = undefined;
          const port = renderPort;
          renderPort = null;
          try {
            active.stop();
          } catch {
            closePortQuietly(port);
          }
        }
      })
      .catch((err) => {
        try {
          obs.error(err, { kind: 'flags.physical-artifacts.render-sync' });
        } catch {
          // Telemetry failure must never suppress port cleanup.
        }
        closePortQuietly(renderPort);
        renderPort = null;
      });

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      stopped = true;
      const active = controller;
      controller = undefined;
      if (active) {
        try {
          active.stop();
        } catch {
          // Never prevent renderController teardown or port cleanup.
        }
      }
      const activeRender = renderController;
      renderController = undefined;
      const port = renderPort;
      renderPort = null;
      if (activeRender) {
        try {
          activeRender.stop();
        } catch {
          closePortQuietly(port);
        }
      } else {
        closePortQuietly(port);
      }
    };
  },
};

export default flag;
