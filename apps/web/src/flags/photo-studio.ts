// ?flags=photo-studio — Cinematic Photo Studio & Postcard Capture (Wave 500+, #3305).
// Strictly opt-in lazy shell: zero eager heavy workspace imports so bare `/` cold-boot stays untouched.
import { obs } from '@arcward/obs';
import type { PhotoStudioController } from '../photo-studio/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const PHOTO_STUDIO_FLAG = 'photo-studio';

const flag: FeatureFlag = {
  name: PHOTO_STUDIO_FLAG,
  task: 'feat-web-photo-studio',
  hub: {
    label: 'Photo Studio',
    milestone: 'other',
    description:
      'Photo Studio v4: 26+ generator postcard stamps, 4:3 framing, live compass bearing, WCAG AAA copy & PNG export (Alt+Shift+9).',
  },
  turnsOn:
    'Cinematic Photo Studio & Postcard Capture: Rule-of-Thirds & Golden Spiral guides, solo lighting presets, aspect letterbox framing & stamped PNG export (Alt+Shift+9)',
  apply(app) {
    let stopped = false;
    let ctrl: PhotoStudioController | null = null;

    void import('../photo-studio/boot.ts')
      .then(({ attachPhotoStudio }) => {
        if (stopped) return;
        ctrl = attachPhotoStudio(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'photo-studio-flag' });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      try {
        ctrl?.stop();
      } catch (err) {
        obs.error(err, { source: 'photo-studio-flag.stop' });
      }
      ctrl = null;
    };
  },
};

export default flag;
