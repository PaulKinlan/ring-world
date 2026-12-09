// ?flags=photo-mode (task feat-photo-mode-timelapse):
// Lazy-loaded Cinematic Photo & Ring-Day Timelapse drawer, solar fraction scrubber, framing guides,
// HUD hide toggle, and Ring-Address Postcard PNG export (Shift+P). Off on bare `/`.
import { obs } from '@arcward/obs';
import type { PhotoModeController } from '../photo-mode/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const PHOTO_MODE_FLAG = 'photo-mode';

const flag: FeatureFlag = {
  name: PHOTO_MODE_FLAG,
  task: 'feat-photo-mode-timelapse',
  turnsOn:
    'Cinematic Photo & Ring-Day Timelapse drawer, solar phase scrubber, framing guides & Postcard PNG export (Shift+P)',
  apply(app) {
    let stopped = false;
    let ctrl: PhotoModeController | null = null;
    void import('../photo-mode/boot.ts')
      .then(({ attachPhotoMode }) => {
        if (stopped) return;
        ctrl = attachPhotoMode(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'photo-mode-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
