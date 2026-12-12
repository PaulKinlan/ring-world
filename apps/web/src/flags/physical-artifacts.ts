import { obs } from '@arcward/obs';
import { type App, defaultWorkers } from '../app.ts';
import type { PhysicalArtifactsRenderController } from '../artifacts/render-sync.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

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

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: PHYSICAL_ARTIFACTS_FLAG,
  defaults: { group: 'world-objects', order: 3 },
  task: 'physical-artifacts',
  hub: {
    label: 'Artifacts',
    milestone: 'm4-transit-lore-building',
    description:
      '3D WebGPU physical Builders’ relics, cairn prisms & wayfinding artifacts grounded across the habitat.',
  },
  turnsOn:
    'Deterministic river bottles and procedural wind chimes with OPFS persistence, 3D WebGPU pass, and spatial chime audio (KeyY)',
  configure(opts) {
    // Capture query string before startApp() URL-sync replaceState strips ?artifact= tokens.
    initialSearch = (opts.location ?? globalThis.location)?.search;
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingPhysicalArtifactsRenderBoot = {
      port1: channel ? channel.port1 : null,
      port2: channel ? channel.port2 : null,
      port2Transferred: false,
      claimed: false,
    };
    pendingRenderBoots.push(entry);

    if (channel) {
      const baseWorkers = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = baseWorkers(kind, index);
        if (kind === 'render' && !entry.port2Transferred && entry.port2) {
          entry.port2Transferred = true;
          try {
            worker.postMessage({ __arcwardPhysicalArtifactsPort: true, port: entry.port2 }, [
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
    if (!app.spec) {
      closePortQuietly(renderPort);
      return;
    }
    let stopped = false;
    let controller: PhysicalArtifactsController | undefined;
    let renderController: PhysicalArtifactsRenderController | undefined;

    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(PHYSICAL_ARTIFACTS_FLAG);

    mountLazyFlag(
      () => import('../artifacts/boot.ts'),
      ({ attachPhysicalArtifacts }) => {
        if (stopped) return;
        controller = attachPhysicalArtifacts(app, {
          ...(capturedSearch !== undefined ? { search: capturedSearch } : {}),
          showTrigger: explicit,
        });
      },
      { isStopped: () => stopped },
    );

    mountLazyFlag(
      () => import('../artifacts/render-sync.ts'),
      ({ attachPhysicalArtifactsRenderSync }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        renderController = attachPhysicalArtifactsRenderSync(
          app,
          ...(renderPort ? [{ renderPort }] : []),
        );
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          obs.error(err, { kind: 'flags.physical-artifacts.render-sync' });
          closePortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
      if (renderController) {
        renderController.stop();
        renderController = undefined;
      } else {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
