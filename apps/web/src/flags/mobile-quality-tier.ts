// mobile-quality-tier (issue #379): phones start at low quality, the canvas resolution
// follows the frame rate, and a browser without WebGPU gets a clear full-screen message.
// On by default for coarse-pointer devices (it is in SKELETON_DEFAULT_FLAGS and checks the
// pointer itself); `?flags=mobile-quality-tier` forces it on a desktop, `?scale=fixed`
// keeps the resolution still for benchmarks, `?flags=no-mobile-quality-tier` turns it off.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { AppOptions } from '../app.ts';
import {
  browserTierEnv,
  configureTier,
  type TierEnv,
  type TierState,
} from '../mobile/quality/configure.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

let state: TierState | undefined;
let desktopBoot: { opts: AppOptions; env: TierEnv } | undefined;

const flag: FeatureFlag = {
  name: 'mobile-quality-tier',
  defaults: { group: 'core', order: 3 },
  task: 'mobile-quality-tier',
  hub: {
    label: 'Mobile Quality Tier',
    milestone: 'm5-survival-inventory',
    description: 'Adaptive mobile resolution scaling & missing-WebGPU guidance screen.',
  },
  turnsOn:
    'phones (or any device with the flag in the link) start at low quality, the canvas resolution adapts to the frame rate, and a missing WebGPU gets a full-screen message',
  configure(opts) {
    state?.dispose();
    const search = (opts.location ?? globalThis.location).search;
    const env = browserTierEnv(search, parseFlags(search), opts);
    const mine = configureTier(opts, env);
    state = mine;
    desktopBoot = mine ? undefined : { opts, env };
    if (!mine) {
      return () => {
        desktopBoot = undefined;
      };
    }
    return () => {
      mine.dispose();
      if (state === mine) state = undefined;
    };
  },
  apply(app) {
    const activeState = state;
    const activeDesktop = desktopBoot;
    if (!activeState && !activeDesktop) return undefined;

    let stopped = false;
    let teardown: (() => void) | undefined;

    mountLazyFlag(
      () => import('../mobile/quality/apply-tier.ts'),
      ({ applyLowTierDesktopGovernor, applyTier }) => {
        if (stopped) return;
        teardown = activeState
          ? applyTier(app, activeState)
          : activeDesktop
            ? applyLowTierDesktopGovernor(app, activeDesktop.opts, activeDesktop.env)
            : undefined;
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          obs.error(err, { source: 'mobile-quality-tier-flag' });
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
    };
  },
};

export default flag;
