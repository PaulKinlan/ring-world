import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Query flag activating river bottles and procedural wind chimes (`?flags=physical-artifacts`, #194). */
export const PHYSICAL_ARTIFACTS_FLAG = 'physical-artifacts';

export interface PhysicalArtifactsController {
  stop(): void;
}

let initialSearch: string | undefined;

const flag: FeatureFlag = {
  name: PHYSICAL_ARTIFACTS_FLAG,
  task: 'physical-artifacts',
  turnsOn:
    'Deterministic river bottles and procedural wind chimes with OPFS persistence and spatial chime audio (KeyY)',
  configure(opts) {
    // Capture query string before startApp() URL-sync replaceState strips ?artifact= tokens.
    initialSearch = (opts.location ?? globalThis.location)?.search;
  },
  apply(app: App) {
    const capturedSearch = initialSearch;
    initialSearch = undefined;
    if (!app.spec) return;
    let stopped = false;
    let controller: PhysicalArtifactsController | undefined;

    void import('../artifacts/boot.ts').then(
      ({ attachPhysicalArtifacts }) => {
        if (stopped) return;
        controller = attachPhysicalArtifacts(
          app,
          capturedSearch !== undefined ? { search: capturedSearch } : undefined,
        );
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
