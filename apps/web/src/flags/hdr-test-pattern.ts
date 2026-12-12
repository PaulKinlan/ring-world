// ?flags=hdr-test-pattern (#4894): the HDR test pattern over the game, for the by-eye check
// on an HDR screen. A debug page: never on by default.
import { obs } from '@arcward/obs';
import type { HdrTestPatternHandle } from '../hdr-sky/test-pattern.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'hdr-test-pattern',
  task: 'web-hdr-sky',
  turnsOn: 'Debug: full-screen HDR test pattern with an Extended/Standard switch',
  apply() {
    let stopped = false;
    let handle: HdrTestPatternHandle | undefined;
    void import('../hdr-sky/test-pattern.ts')
      .then(({ mountHdrTestPattern }) => {
        if (stopped) return;
        handle = mountHdrTestPattern();
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'hdr-test-pattern-flag' });
      });
    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
