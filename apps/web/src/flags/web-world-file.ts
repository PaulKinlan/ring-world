// ?flags=world-file (idea W8 "Keep your world", design 48, task web-world-file #4914):
// Options gets "Save my world to a file" and "Load a world file". Off by default. Nothing
// is loaded until the flag is on: the buttons, the file format and the save registry all
// arrive through the dynamic import below.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const WORLD_FILE_FLAG = 'world-file';

const flag: FeatureFlag = {
  name: WORLD_FILE_FLAG,
  task: 'web-world-file',
  turnsOn:
    'Options gains "Your world": save everything you have made to one .arcward file, and load one back (add to your world or replace it)',
  apply() {
    let stopped = false;
    let detach: (() => void) | undefined;

    void import('../world-file/ui/boot.ts')
      .then(({ attachWorldFile }) => {
        if (stopped) return;
        detach = attachWorldFile();
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flags.world-file.boot' });
      });

    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
