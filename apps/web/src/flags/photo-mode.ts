// ?flags=photo-mode (task feat-photo-mode-timelapse):
// Lazy-loaded Cinematic Photo & Ring-Day Timelapse drawer, solar fraction scrubber, framing guides,
// HUD hide toggle, and Ring-Address Postcard PNG export (Shift+P).
// #4765: Explicit `?flags=photo-mode` loads eagerly; bare `/` keeps only a Shift+P listener stub.
import type { PhotoModeController } from '../photo-mode/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export const PHOTO_MODE_FLAG = 'photo-mode';

const flag: FeatureFlag = {
  name: PHOTO_MODE_FLAG,
  task: 'feat-photo-mode-timelapse',
  defaultEnabled: true,
  turnsOn:
    'Cinematic Photo & Ring-Day Timelapse drawer, solar phase scrubber, framing guides & Postcard PNG export (Shift+P)',
  apply(app) {
    let stopped = false;
    let ctrl: PhotoModeController | null = null;
    let stopStub: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(PHOTO_MODE_FLAG);

    if (explicit) {
      void import('../photo-mode/boot.ts')
        .then(({ attachPhotoMode }) => {
          if (stopped) return;
          ctrl = attachPhotoMode(app);
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'photo-mode-flag');
        });
    } else {
      void import('../photo-mode/stub.ts')
        .then(({ attachPhotoModeStub }) => {
          if (stopped) return;
          stopStub = attachPhotoModeStub(app);
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'photo-mode-flag');
        });
    }

    return () => {
      stopped = true;
      stopStub?.();
      stopStub = undefined;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
