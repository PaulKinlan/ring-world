// ?flags=hydro-skimmer (Refs #173 Mechanic #5):
// Enables the river hydro-skimmer hydrofoil lift physics, rim-cascade glider handoff
// preview, and optional procedural foil audio cues (`Alt+Shift+Home` toggle, `Alt+Shift+/`
// skim preview). Explicit `?flags=hydro-skimmer` loads eagerly; dormant bare `/` boots keep
// `@arcward/sim` and `hydro-skimmer/boot.ts` completely off the main thread until the first
// `Alt+Shift+Home` or `Alt+Shift+/` hotkey press (#4765).
import { obs } from '@arcward/obs';
import type { HydroSkimmerController } from '../hydro-skimmer/boot.ts';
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

export const HYDRO_SKIMMER_FLAG = 'hydro-skimmer';

const TOGGLE_CODE = 'Home';
const PREVIEW_CODE = 'Slash';

const flag: FeatureFlag = {
  name: HYDRO_SKIMMER_FLAG,
  task: 'sim-hydro-skimmer',
  defaultEnabled: true,
  turnsOn:
    'River hydro-skimmer hydrofoil lift physics, rim-cascade glider handoff preview & foil audio cues (Alt+Shift+Home toggle, Alt+Shift+/ skim preview)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let loading = false;
    let pendingVisible = false;
    let pendingPreview = false;
    let controller: HydroSkimmerController | undefined;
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
        if (triggerPreview) controller.triggerPreviewSkim();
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

      void import('../hydro-skimmer/boot.ts').then(
        ({ attachHydroSkimmer }) => {
          loading = false;
          if (stopped) return;
          detachStub();
          const wantVisible = pendingVisible;
          const wantPreview = pendingPreview;
          pendingVisible = false;
          pendingPreview = false;
          const mounted = attachHydroSkimmer(app, {
            initialVisible: isExplicitFlag(app, HYDRO_SKIMMER_FLAG) || wantVisible,
          });
          if (stopped) {
            mounted.stop();
            return;
          }
          controller = mounted;
          if (wantPreview) mounted.triggerPreviewSkim();
        },
        (err: unknown) => {
          loading = false;
          pendingVisible = false;
          pendingPreview = false;
          if (!stopped) {
            obs.error(err, { kind: 'flag.hydro-skimmer.load' });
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

    if (isExplicitFlag(app, HYDRO_SKIMMER_FLAG)) {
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
