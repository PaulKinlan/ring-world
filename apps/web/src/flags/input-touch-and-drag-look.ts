// ?flags=input-touch-and-drag-look (task input-touch-and-drag-look, #381): phones and
// tablets get a floating move stick under the left thumb, drag-to-look under the right,
// and Survey / Jump / Fly buttons; mouse and pen can drag to look without pointer lock
// (a quick click still locks). Add `keyboard-look` to the flags for W A S D plus
// arrow-key look. The overlay wiring is in `src/integration/touch-api.ts`.
import { parseFlags } from '@arcward/core';
import { defaultBindings, keyboardLookBindings } from '@arcward/input';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const KEYBOARD_LOOK_FLAG = 'keyboard-look';

const flag: FeatureFlag = {
  name: 'input-touch-and-drag-look',
  task: 'input-touch-and-drag-look',
  turnsOn:
    'Touch controls (left thumb moves, right thumb looks, buttons), mouse drag-to-look, keyboard look',
  configure(opts) {
    const search = (opts.location ?? globalThis.location)?.search ?? '';
    const keyboardLook = parseFlags(search).has(KEYBOARD_LOOK_FLAG);
    opts.inputOptions = {
      ...opts.inputOptions,
      bindings: keyboardLook ? keyboardLookBindings : defaultBindings,
      dragLook: {},
      touch: {},
    };
  },
};

export default flag;
