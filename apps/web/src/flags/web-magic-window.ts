// ?flags=magic-window (task web-magic-window, design 43, idea W2): on a phone, a "Look
// around" button makes the view follow the phone; a second tap gives it back to the thumb.
// A link with `?look=window` shows the button prominently on arrival; it never starts by
// itself. Not shown where the device sends no orientation readings (desktop). The button
// loads on demand; only the small link check is part of the main bundle.
import { obs } from '@arcward/obs';
import type { MagicWindowController } from '../magic-window/boot.ts';
import {
  arrivedWithWindowLook,
  MAGIC_WINDOW_FLAG,
  rememberWindowLookArrival,
  wantsWindowLook,
} from '../magic-window/link.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { MAGIC_WINDOW_FLAG };

const flag: FeatureFlag = {
  name: MAGIC_WINDOW_FLAG,
  task: 'web-magic-window',
  turnsOn:
    'Magic window: on a phone, a "Look around" button makes the view follow the phone (a link with ?look=window shows it prominently)',
  // Before boot: the page rewrites its address once it is running, and `look=window` is
  // not part of a world address, so note now whether the link asked.
  configure(opts) {
    const loc = opts.location ?? globalThis.location;
    rememberWindowLookArrival(wantsWindowLook(loc?.search));
    return () => rememberWindowLookArrival(false);
  },
  apply(app) {
    let stopped = false;
    let ctrl: MagicWindowController | undefined;
    const prominent = arrivedWithWindowLook();
    void import('../magic-window/boot.ts').then(
      ({ attachMagicWindow }) => {
        if (stopped) return;
        ctrl = attachMagicWindow(app, { prominent });
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { source: 'magic-window-flag' });
      },
    );
    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
