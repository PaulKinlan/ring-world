// ?flags=input-touch-and-drag-look (task input-touch-and-drag-look, #381): phones and
// tablets get a floating move stick under the left thumb, drag-to-look under the right,
// and Survey / Jump / Fly buttons; mouse and pen can drag to look without pointer lock
// (a quick click still locks). Add `keyboard-look` to the flags for W A S D plus
// arrow-key look. The overlay wiring is in `src/integration/touch-api.ts`.
// On by default (SKELETON_DEFAULT_FLAGS, task mobile-integration #476): touch handling
// reacts only to touch pointers and the touch panel shows only on a touch screen, and the
// mouse settings here are the input defaults, so a mouse and keyboard laptop is unchanged.
// `?flags=no-input-touch-and-drag-look` turns it off.
import { parseFlags } from '@arcward/core';
import { defaultBindings, keyboardLookBindings } from '@arcward/input';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const KEYBOARD_LOOK_FLAG = 'keyboard-look';

const flag: FeatureFlag = {
  name: 'input-touch-and-drag-look',
  defaults: { group: 'core', order: 4 },
  task: 'input-touch-and-drag-look',
  hub: {
    label: 'Touch & Drag Look',
    milestone: 'm5-survival-inventory',
    description: 'Dual-thumb touch sticks/buttons, mouse drag-to-look & keyboard look.',
  },
  turnsOn:
    'Touch controls (left thumb moves, right thumb looks, buttons), mouse drag-to-look, keyboard look',
  configure(opts) {
    const search = (opts.location ?? globalThis.location)?.search ?? '';
    const requested = parseFlags(search);
    const keyboardLook = requested.has(KEYBOARD_LOOK_FLAG);
    opts.inputOptions = {
      ...opts.inputOptions,
      bindings: keyboardLook ? keyboardLookBindings : defaultBindings,
      dragLook: {},
      touch: {},
    };
    const disableTraversalFeel =
      requested.has('no-traversal-feel') || requested.has('-traversal-feel');
    if (!disableTraversalFeel) {
      const existing = opts.workerFlags ?? [];
      if (!existing.includes('traversal-feel')) {
        opts.workerFlags = [...existing, 'traversal-feel'];
      }
    }
  },
};

export default flag;
