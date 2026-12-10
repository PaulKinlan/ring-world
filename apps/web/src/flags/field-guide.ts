// ?flags=field-guide — Live Naturalist & Astrophysics Field Guide.
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FieldGuideController } from '../field-guide/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the naturalist & astrophysics field guide (`?flags=field-guide`). */
export const FIELD_GUIDE_FLAG = 'field-guide';

const flag: FeatureFlag = {
  name: FIELD_GUIDE_FLAG,
  task: 'feat-web-field-guide',
  defaultEnabled: true,
  turnsOn:
    'Live naturalist & astrophysics field guide with contextual world phenomena and auto-discovery checklist (Alt+Shift+3)',
  apply(app) {
    let stopped = false;
    let ctrl: FieldGuideController | null = null;

    void import('../field-guide/boot.ts')
      .then(({ attachFieldGuide }) => {
        if (stopped) return;
        ctrl = attachFieldGuide(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'field-guide-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
