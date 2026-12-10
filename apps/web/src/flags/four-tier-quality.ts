// ?flags=four-tier-quality (Refs #4603):
// Enables smart integrated-GPU default (`medium` on Apple Silicon / integrated laptops, `low` on
// mobile, `high` on discrete desktop GPUs) and automatic `ultra -> high -> medium -> low`
// downshift on sustained `render.tier-heavy` signals. Zero bare `/` bundle/runtime cost.
import { obs } from '@arcward/obs';
import type { FourTierQualityHandle } from '../four-tier-quality/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FOUR_TIER_QUALITY_FLAG = 'four-tier-quality';

const flag: FeatureFlag = {
  name: FOUR_TIER_QUALITY_FLAG,
  task: 'feat-4603-four-tier-quality-engine-and-smart-default',
  turnsOn:
    'Smart integrated-GPU default (`medium` on Apple Silicon / laptops) and automatic `ultra -> high -> medium -> low` downshift on sustained GPU contention',
  configure(opts) {
    const hadField = Object.hasOwn(opts, 'enableSmartQualityDefault');
    const prev = opts.enableSmartQualityDefault;
    opts.enableSmartQualityDefault = true;
    return () => {
      if (hadField) {
        opts.enableSmartQualityDefault = prev;
      } else {
        delete opts.enableSmartQualityDefault;
      }
    };
  },
  apply(app) {
    let stopped = false;
    let handle: FourTierQualityHandle | undefined;

    void import('../four-tier-quality/boot.ts')
      .then(({ attachFourTierQuality }) => {
        if (stopped) return;
        const mounted = attachFourTierQuality(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.four-tier-quality.boot' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
