// The ring of light (design 82), on by default; `?flags=no-ring-pulse` switches it off. Press Shift+O
// to send light both ways round the ring and watch it climb the arch and come home. The same flag name switches on the `ring-pulse` render pass; this
// file hands the render worker a private MessagePort for it. The page code loads on demand.
import type { RingPulseController } from '../ring-pulse/boot.ts';
import { claimBootPort, closeBootPortQuietly, type FeatureFlag } from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const RING_PULSE_PAGE_FLAG = 'ring-pulse';
const PORT = '__arcwardRingPulsePort';

const flag: FeatureFlag = {
  name: RING_PULSE_PAGE_FLAG,
  stage: 'core',
  // The render worker needs the name too: it builds the pass that draws the light.
  defaults: { group: 'core', order: 7 },
  task: 'ring-pulse',
  bootPorts: [{ worker: 'render', token: PORT }],
  hub: {
    label: 'Ring of Light',
    milestone: 'm3-living-ring',
    description: 'Send light both ways round the ring (Shift+O) and watch it come home.',
  },
  turnsOn:
    'Ring of light: Shift+O sends light both ways round the ring, up the arch and home again, with how long light really takes',
  apply(app) {
    const port = claimBootPort(app, PORT);
    let stopped = false;
    let controller: RingPulseController | undefined;
    mountLazyFlag(
      () => import('../ring-pulse/boot.ts'),
      ({ attachRingPulse }) => {
        if (stopped) return;
        controller = attachRingPulse(app, { port: port ?? null });
      },
      { isStopped: () => stopped, onError: () => closeBootPortQuietly(port) },
    );
    return () => {
      stopped = true;
      if (controller) controller.stop();
      else closeBootPortQuietly(port);
    };
  },
};

export default flag;
