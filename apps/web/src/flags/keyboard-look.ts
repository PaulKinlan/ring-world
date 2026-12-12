// ?flags=keyboard-look (task input-touch-and-drag-look, #381): W A S D move and the arrow keys look. The flag works on its own: it sets the input bindings itself, so it does not depend on `input-touch-and-drag-look` being on (that flag reads the same name when it builds its bindings, and both choose the same ones).
import { keyboardLookBindings } from '@arcward/input';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { KEYBOARD_LOOK_FLAG } from './input-touch-and-drag-look.ts';

const flag: FeatureFlag = {
  name: KEYBOARD_LOOK_FLAG,
  task: 'input-touch-and-drag-look',
  turnsOn: 'Look with the arrow keys while W A S D move',
  configure(opts) {
    opts.inputOptions = { ...opts.inputOptions, bindings: keyboardLookBindings };
    return undefined;
  },
};

export default flag;
