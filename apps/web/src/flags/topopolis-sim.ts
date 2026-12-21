// ?flags=topopolis-sim (design 74): opt-in Topopolis Systems Lab drawer & live
// multi-segment biosphere/hydrology/infrastructure telemetry for topopolis habitats.
// Apply-only lazy flag: keeps bare / cold boot at zero added JS cost until enabled.

import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag enabling the Topopolis Systems Lab and coupled sim runtime. */
export const TOPOPOLIS_SIM_FLAG = 'topopolis-sim';

const flag: FeatureFlag = {
  name: TOPOPOLIS_SIM_FLAG,
  stage: 'opt-in',
  task: 'web-topopolis-lab',
  hub: {
    label: 'Topopolis Systems Lab',
    milestone: 'm3-living-ring',
    description:
      'Coupled quad-river ecology, amphibious physiology, and dual-layer infrastructure inspector for topopolis habitats (Alt+Shift+PgUp).',
  },
  turnsOn:
    'Topopolis Systems Lab (Alt+Shift+PgUp): 4-tab coupled hydrology, double-shell thermal, biosphere drift & governor lab for topopolis habitats',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    mountLazyFlag(
      () => import('../topopolis-lab/boot.ts'),
      ({ attachTopopolisLab }) => {
        if (stopped) return;
        detach = attachTopopolisLab(app);
      },
      { isStopped: () => stopped },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
