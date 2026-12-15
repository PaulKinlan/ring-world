// four-tier-quality (Closes #4603, decision 2026-12-10-four-tier-quality-and-smart-default):
// Default-on smart integrated-GPU default (`medium` on Apple Silicon / integrated laptops, `low` on
// mobile, `high` on discrete desktop GPUs) and automatic `ultra -> high -> medium -> low`
// downshift on sustained `render.tier-heavy` signals when neither `?q=` nor an Options pick pins
// the tier. `?flags=no-four-tier-quality` restores legacy 2-tier behavior. Heavy boot stays lazy.
import { obs } from '@arcward/obs';
import { attachFourTierQuality, type FourTierQualityHandle } from '../four-tier-quality/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const FOUR_TIER_QUALITY_FLAG = 'four-tier-quality';

const flag: FeatureFlag = {
  name: FOUR_TIER_QUALITY_FLAG,
  defaultEnabled: true,
  task: 'feat-4603-four-tier-quality-engine-and-smart-default',
  turnsOn:
    'Smart integrated-GPU default (`medium` on Apple Silicon / laptops) and automatic `ultra -> high -> medium -> low` downshift on sustained GPU contention',
  bootEnableSmartQualityDefault: true,
  apply(app) {
    let stopped = false;
    let handle: FourTierQualityHandle | undefined;

    mountLazyFlag(
      () => Promise.resolve({ attachFourTierQuality }),
      ({ attachFourTierQuality: attach }) => {
        if (stopped) return;
        const mounted = attach(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          obs.error(err, { kind: 'flags.four-tier-quality.boot' });
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
