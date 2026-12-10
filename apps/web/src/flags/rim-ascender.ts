// ?flags=rim-ascender (Refs #173 Mechanic #3):
// Enables the live rim-wall barometric atmosphere, magnetic funicular climb, vacuum sky-track,
// and controlled re-entry telemetry bridge (`Alt+Shift+'` toggle, `Alt+Shift+\`` 3-phase preview).
// Explicit `?flags=rim-ascender` loads eagerly; dormant bare `/` boots keep `@arcward/sim` and
// `rim-ascender/boot.ts` completely off the main thread until the first hotkey press (#4765).
import { obs } from '@arcward/obs';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { RimAscenderController } from '../rim-ascender/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/**
 * Core default boots (Flag Graduation Wave 7) keep the gauge hidden until its hotkey; an explicit
 * `?flags=<name>` link shows it straight away, as before graduation.
 */
function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

export const RIM_ASCENDER_FLAG = 'rim-ascender';

const TOGGLE_CODE = 'Quote';
const PREVIEW_CODE = 'Backquote';

const flag: FeatureFlag = {
  name: RIM_ASCENDER_FLAG,
  task: 'sim-rim-ascender',
  defaultEnabled: true,
  turnsOn:
    "Rim-wall barometric atmosphere, vacuum sky-track & ascender telemetry bridge (Alt+Shift+' toggle, Alt+Shift+` 3-phase preview)",
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let loading = false;
    let pendingVisible = false;
    let pendingPreview = false;
    let controller: RimAscenderController | undefined;
    const win = typeof window !== 'undefined' ? window : undefined;
    const doc = typeof document !== 'undefined' ? document : undefined;
    let stubAttached = false;

    const detachStub = (): void => {
      if (!stubAttached || !win) return;
      stubAttached = false;
      try {
        win.removeEventListener('keydown', onStubKeyDown, true);
      } catch {
        // Ignore restricted host teardown errors.
      }
    };

    const load = (forceVisible: boolean, triggerPreview: boolean): void => {
      if (stopped) return;
      if (controller) {
        if (triggerPreview) controller.triggerPreviewTrip('anti-spin');
        else if (forceVisible) controller.toggleVisible();
        return;
      }
      if (triggerPreview) {
        pendingVisible = true;
        pendingPreview = true;
      } else if (forceVisible) {
        pendingVisible = !pendingVisible;
      }
      if (loading) return;
      loading = true;

      void import('../rim-ascender/boot.ts').then(
        ({ attachRimAscender }) => {
          loading = false;
          if (stopped) return;
          detachStub();
          const wantVisible = pendingVisible;
          const wantPreview = pendingPreview;
          pendingVisible = false;
          pendingPreview = false;
          const mounted = attachRimAscender(app, {
            initialVisible: isExplicitFlag(app, RIM_ASCENDER_FLAG) || wantVisible,
          });
          if (stopped) {
            mounted.stop();
            return;
          }
          controller = mounted;
          if (wantPreview) mounted.triggerPreviewTrip('anti-spin');
        },
        (err: unknown) => {
          loading = false;
          pendingVisible = false;
          pendingPreview = false;
          if (!stopped) {
            obs.error(err, { kind: 'flag.rim-ascender.load' });
          }
        },
      );
    };

    function onStubKeyDown(ev: Event): void {
      if (stopped || !doc) return;
      const ke = ev as KeyboardEvent;
      if (ke.code !== TOGGLE_CODE && ke.code !== PREVIEW_CODE) return;
      if (ke.defaultPrevented || ke.repeat || ke.isComposing || ke.keyCode === 229) return;
      if (!ke.altKey || !ke.shiftKey || ke.ctrlKey || ke.metaKey) return;
      if (isEditableKeyTarget(ke, doc) || hasOpenModalDialog(doc) || isCleanViewActive(doc)) return;
      ke.preventDefault();
      if (ke.code === TOGGLE_CODE) {
        load(true, false);
      } else {
        load(true, true);
      }
    }

    if (isExplicitFlag(app, RIM_ASCENDER_FLAG)) {
      load(false, false);
    } else if (win && typeof win.addEventListener === 'function') {
      stubAttached = true;
      try {
        win.addEventListener('keydown', onStubKeyDown, true);
      } catch {
        stubAttached = false;
      }
    }

    return () => {
      stopped = true;
      detachStub();
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
