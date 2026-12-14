// ?flags=shared-traces (#5986): expedition traces in shared `/w/<ring>` worlds. An explorer
// links a few of their own cairns to a destination; others discover the trace later through a
// subtle nearby cue and can follow it while the author is offline. Private `/r/` worlds never
// load the feature or touch the network; heavy code stays behind a dynamic import.
import { isSharedWorldPath } from '../shared-world/pathname.ts';
import type { SharedTracesController } from '../shared-world/traces/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SHARED_TRACES_FLAG = 'shared-traces';

function onSharedPath(): boolean {
  try {
    const p = globalThis.location?.pathname;
    return isSharedWorldPath(p);
  } catch {
    return false;
  }
}

const flag: FeatureFlag = {
  name: SHARED_TRACES_FLAG,
  task: 'feat-5986-offline-expedition-traces',
  stage: 'experimental',
  ownerIssue: 5986,
  hub: {
    label: 'Expedition Traces',
    milestone: 'other',
    description:
      'Leave a short trail of your cairns to a view or a repair in a shared world; others can find and follow it later.',
  },
  turnsOn:
    'Shared-world expedition traces: publish a few of your cairns as a route to a destination, and discover and follow traces others left (silent on /r/)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let loading = false;
    let controller: SharedTracesController | undefined;

    const attach = (): void => {
      if (stopped || loading || controller) return;
      loading = true;
      void import('../shared-world/traces/boot.ts').then(
        ({ attachSharedTraces }) => {
          loading = false;
          if (stopped) return;
          controller = attachSharedTraces(app, { shared: true });
        },
        () => {
          loading = false;
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    };

    if (app.address?.shared === true || onSharedPath()) attach();
    let unsubRing: (() => void) | undefined;
    if (!controller && typeof app.onRingChange === 'function') {
      unsubRing = app.onRingChange((next) => {
        if (next?.address?.shared === true || onSharedPath()) attach();
      });
    }

    return () => {
      stopped = true;
      unsubRing?.();
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
