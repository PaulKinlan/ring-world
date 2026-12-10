// ?flags=coriolis-hops (Refs #173):
// Enables the rotating-frame Coriolis hop physics preview and effective-gravity HUD gauge
// (`Alt+Shift+\` toggle, `Alt+Shift+-` sample hop preview). Explicit `?flags=coriolis-hops`
// loads eagerly; dormant bare `/` boots keep `@arcward/sim` and `coriolis-hops/boot.ts`
// completely off the main thread until the first `Alt+Shift+\` or `Alt+Shift+-` hotkey (#4765).
import { obs } from '@arcward/obs';
import type { CoriolisHopsController } from '../coriolis-hops/boot.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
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

export const CORIOLIS_HOPS_FLAG = 'coriolis-hops';

const TOGGLE_CODE = 'Backslash';
const PREVIEW_CODE = 'Minus';

const flag: FeatureFlag = {
  name: CORIOLIS_HOPS_FLAG,
  task: 'sim-coriolis-hops',
  defaultEnabled: true,
  turnsOn:
    'Coriolis hop physics preview & rotating-frame effective-gravity gauge (Alt+Shift+\\ toggle, Alt+Shift+- hop preview)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let loading = false;
    let pendingVisible = false;
    let pendingPreview = false;
    let controller: CoriolisHopsController | undefined;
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
        if (triggerPreview) controller.triggerPreviewHop('anti-spin');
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

      void import('../coriolis-hops/boot.ts').then(
        ({ attachCoriolisHops }) => {
          loading = false;
          if (stopped) return;
          detachStub();
          const wantVisible = pendingVisible;
          const wantPreview = pendingPreview;
          pendingVisible = false;
          pendingPreview = false;
          const mounted = attachCoriolisHops(app, {
            initialVisible: isExplicitFlag(app, CORIOLIS_HOPS_FLAG) || wantVisible,
          });
          if (stopped) {
            mounted.stop();
            return;
          }
          controller = mounted;
          if (wantPreview) mounted.triggerPreviewHop('anti-spin');
        },
        (err: unknown) => {
          loading = false;
          pendingVisible = false;
          pendingPreview = false;
          if (!stopped) {
            obs.error(err, { kind: 'flag.coriolis-hops.load' });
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

    if (isExplicitFlag(app, CORIOLIS_HOPS_FLAG)) {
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
