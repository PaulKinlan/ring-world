// ?flags=interaction-v2: experimental drag-first trackpad & exploration interaction model.
// - Disables accidental single-click Pointer Lock (`lockOnClick: false`) while preserving
//   smooth drag-to-look (double-click canvas or press L to enter/exit FPS Pointer Lock).
// - Composes with `?flags=traversal-feel` (unless `no-traversal-feel` / `-traversal-feel` is set)
//   for walk-mode scroll pace, brisk walk/sprint/strider momentum, coyote jump, and damped fly.
// - Adds double-tap Space to toggle Walk/Fly, V for hands-free Auto-Walk/Cruise (brake on S),
//   and a subtle persistent center aim dot while unlocked.
import { parseFlags } from '@arcward/core';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const INTERACTION_V2_FLAG = 'interaction-v2';

const flag: FeatureFlag = {
  name: INTERACTION_V2_FLAG,
  task: 'interaction-v2',
  turnsOn:
    'Drag-first trackpad look (no single-click lock), double-tap Space fly, V auto-walk cruise, and subtle aim reticle',
  configure(opts) {
    const search = (opts.location ?? globalThis.location)?.search ?? '';
    const requested = parseFlags(search);
    opts.inputOptions = {
      ...opts.inputOptions,
      lockOnClick: false,
      dragLook: opts.inputOptions?.dragLook ?? {},
      touch: opts.inputOptions?.touch ?? {},
    };
    const disableTraversalFeel =
      requested.has('no-traversal-feel') || requested.has('-traversal-feel');
    if (!disableTraversalFeel) {
      const existing = opts.workerFlags ?? [];
      if (!existing.includes('traversal-feel')) {
        opts.workerFlags = [...existing, 'traversal-feel'];
      }
    }
    return undefined;
  },
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../interaction-v2/boot.ts').then(
      ({ attachInteractionV2 }) => {
        if (stopped) return;
        detach = attachInteractionV2(app);
      },
      () => {
        // Optional interaction prototype; dynamic load failure never interrupts boot.
      },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
