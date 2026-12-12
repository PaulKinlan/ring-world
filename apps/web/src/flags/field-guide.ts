// ?flags=field-guide — Live Naturalist & Astrophysics Field Guide.
// #4765: Explicit `?flags=field-guide` loads eagerly; bare `/` mounts a lightweight resting pill
// stub (0 polling timers) until clicked, Alt+Shift+3 pressed, discovery event, or movement.
import type { FieldGuideController } from '../field-guide/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

/** Canonical query flag enabling the naturalist & astrophysics field guide (`?flags=field-guide`). */
export const FIELD_GUIDE_FLAG = 'field-guide';

const flag: FeatureFlag = {
  name: FIELD_GUIDE_FLAG,
  task: 'feat-web-field-guide',
  hub: {
    label: 'Field Guide',
    milestone: 'other',
    description:
      'Live Naturalist & Astrophysics Field Guide with contextual habitat physics cards & auto-discovery milestones (Alt+Shift+3).',
  },
  defaultEnabled: true,
  turnsOn:
    'Live naturalist & astrophysics field guide with contextual world phenomena and auto-discovery checklist (Alt+Shift+3)',
  apply(app) {
    let stopped = false;
    let ctrl: FieldGuideController | null = null;
    let stopStub: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(FIELD_GUIDE_FLAG);

    if (explicit) {
      void import('../field-guide/boot.ts')
        .then(({ attachFieldGuide }) => {
          if (stopped) return;
          ctrl = attachFieldGuide(app, { mountTrigger: true });
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'field-guide-flag');
        });
    } else {
      void import('../field-guide/stub.ts')
        .then(({ attachFieldGuideStub }) => {
          if (stopped) return;
          stopStub = attachFieldGuideStub(app, { mountTrigger: false });
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'field-guide-flag');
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
