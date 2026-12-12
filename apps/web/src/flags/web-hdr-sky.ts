// ?flags=hdr-sky (#4894, docs/design/42-hdr-sky.md): the HDR sky on HDR screens, with its
// row in Options. Off by default until Paul has looked at it on an HDR screen (choice H1).
import { obs } from '@arcward/obs';
import type { HdrSkyHandle } from '../hdr-sky/boot.ts';
import { HDR_SKY_FLAG } from '../hdr-sky/settings.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: HDR_SKY_FLAG,
  task: 'web-hdr-sky',
  turnsOn:
    'HDR sky on HDR screens: brighter star, arch and glitter; Auto/Off and strength in Options',
  apply(app) {
    let stopped = false;
    let handle: HdrSkyHandle | undefined;
    void import('../hdr-sky/boot.ts')
      .then(({ attachHdrSky }) => {
        if (stopped) return;
        handle = attachHdrSky(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'hdr-sky-flag' });
      });
    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
