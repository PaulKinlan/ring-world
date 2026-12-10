// mobile-quality-tier (issue #379): phones start at low quality, the canvas resolution
// follows the frame rate, and a browser without WebGPU gets a clear full-screen message.
// On by default for coarse-pointer devices (it is in SKELETON_DEFAULT_FLAGS and checks the
// pointer itself); `?flags=mobile-quality-tier` forces it on a desktop, `?scale=fixed`
// keeps the resolution still for benchmarks, `?flags=no-mobile-quality-tier` turns it off.
import { parseFlags } from '@arcward/core';
import type { AppOptions } from '../app.ts';
import {
  applyLowTierDesktopGovernor,
  applyTier,
  browserTierEnv,
  configureTier,
  type TierEnv,
  type TierState,
} from '../mobile/quality/tier.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

let state: TierState | undefined;
let desktopBoot: { opts: AppOptions; env: TierEnv } | undefined;

const flag: FeatureFlag = {
  name: 'mobile-quality-tier',
  task: 'mobile-quality-tier',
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
    if (state) return applyTier(app, state);
    if (desktopBoot) return applyLowTierDesktopGovernor(app, desktopBoot.opts, desktopBoot.env);
    return undefined;
  },
};

export default flag;
