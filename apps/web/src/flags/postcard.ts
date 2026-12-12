// ?flags=postcard (issue #251): adds a lightweight one-click clean postcard screenshot pill
// (`P` shortcut) beside Share with optional bottom address caption, optional 2× scaled export,
// PNG download, and canonical share-link clipboard copy. Heavy UI/compositor code stays behind
// a dynamic import so the flag costs nothing when disabled.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'postcard',
  task: 'postcard-capture',
  hub: {
    label: 'Postcard Capture',
    milestone: 'm5-survival-inventory',
    description: 'Clean PNG postcard export with optional ring address caption & share URL (KeyP).',
  },
  turnsOn: 'One-click clean postcard PNG capture with optional address caption and link copy',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../postcard/boot.ts').then(
      ({ attachPostcardCapture }) => {
        if (stopped) return;
        detach = attachPostcardCapture(app);
      },
      () => {
        // Postcard export is optional; dynamic load failure never blocks the game.
      },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
