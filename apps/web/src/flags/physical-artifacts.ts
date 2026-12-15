import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { PhysicalArtifactsRenderController } from '../artifacts/render-sync.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Query flag activating river bottles and procedural wind chimes (`?flags=physical-artifacts`, #194). */
export const PHYSICAL_ARTIFACTS_FLAG = 'physical-artifacts';
const PHYSICAL_ARTIFACTS_PORT_TOKEN = '__arcwardPhysicalArtifactsPort';
const PHYSICAL_ARTIFACTS_BOOT = {
  bootPorts: [{ worker: 'render', token: PHYSICAL_ARTIFACTS_PORT_TOKEN }],
} as const;

export interface PhysicalArtifactsController {
  stop(): void;
}

let initialSearch: string | undefined;

const flag: FeatureFlag = {
  name: PHYSICAL_ARTIFACTS_FLAG,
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
    return configureDeclarativeBoot(PHYSICAL_ARTIFACTS_BOOT, opts);
  },
  apply(app: App) {
    const capturedSearch = initialSearch;
    initialSearch = undefined;
    const renderPort = claimBootPort(app, PHYSICAL_ARTIFACTS_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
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
          closeBootPortQuietly(renderPort);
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
          closeBootPortQuietly(renderPort);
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
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
