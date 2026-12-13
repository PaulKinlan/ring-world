// ?flags=world-lab (#2219): Geometry & Generator Switcher letting players jump between
// Open Rings, Closed Cylinders (Option A continuous land vs Option B alternating land/window bands),
// Deep Cylinders, and pluggable worldgen profiles in 1 click.
// Explicit `?flags=world-lab` loads immediately; bare `/` boots keep `@arcward/worldgen`
// and `world-lab/boot.ts` completely off the main thread until `Alt+Shift+0` or an explicit
// open/apply event (#4765).
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const WORLD_LAB_FLAG = 'world-lab';
const WORLD_LAB_APPLY_EVENT = 'arcward:world-lab-apply';
const WORLD_LAB_OPEN_EVENT = 'arcward:open-world-lab';

function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

const flag: FeatureFlag = {
  name: WORLD_LAB_FLAG,
  task: 'world-lab',
  hub: {
    label: 'World Lab',
    milestone: 'other',
    description:
      'World Lab v8 switcher for Open Rings, Closed Cylinders, Deep Cylinders, 26+ pluggable world generators, category chips, search & Copy Link (Alt+Shift+0).',
  },
  turnsOn:
    'World Lab (Alt+Shift+W): 1-click switcher for Open Ring, Closed Cylinder, Deep Cylinder & worldgen profiles',
  apply(app) {
    let stopped = false;
    let loading = false;
    let openOnStart = false;
    let pendingApplyDetail: unknown;
    let detach: (() => void) | undefined;
    let stubAttached = false;
    const doc = typeof document !== 'undefined' ? document : undefined;

    const detachStub = (): void => {
      if (!stubAttached || !doc) return;
      stubAttached = false;
      try {
        doc.removeEventListener('keydown', onStubKeyDown);
        doc.removeEventListener(WORLD_LAB_OPEN_EVENT, onStubOpen);
        doc.removeEventListener(WORLD_LAB_APPLY_EVENT, onStubApply);
      } catch {
        // Ignore restricted host teardown errors.
      }
    };

    const load = (open: boolean, replayApplyDetail?: unknown): void => {
      if (stopped || detach) return;
      // Tools and apply events can arrive before the dynamic bridge import resolves (#5592, #5661).
      openOnStart ||= open;
      if (replayApplyDetail !== undefined && replayApplyDetail !== null) {
        pendingApplyDetail = replayApplyDetail;
      }
      if (loading) return;
      loading = true;
      void import('../world-lab/boot.ts').then(
        ({ attachWorldLab }) => {
          loading = false;
          const shouldOpen = openOnStart;
          const applyDetail = pendingApplyDetail;
          openOnStart = false;
          pendingApplyDetail = undefined;
          if (stopped) return;
          detachStub();
          detach = attachWorldLab(app, shouldOpen ? { openOnStart: true } : undefined);
          if (applyDetail !== undefined && doc && typeof CustomEvent === 'function') {
            void Promise.resolve(app.started).then(
              (ok) => {
                if (!ok || stopped) return;
                try {
                  doc.dispatchEvent(
                    new CustomEvent(WORLD_LAB_APPLY_EVENT, { detail: applyDetail }),
                  );
                } catch {
                  // Isolate synthetic dispatch failures cleanly.
                }
              },
              () => {
                // Startup errors are handled by the shell; avoid unhandled rejections.
              },
            );
          }
        },
        () => {
          loading = false;
          openOnStart = false;
          pendingApplyDetail = undefined;
          // Optional experimental switcher; dynamic load failure never interrupts boot.
        },
      );
    };

    function onStubKeyDown(ev: Event): void {
      if (stopped || !doc) return;
      const ke = ev as KeyboardEvent;
      if (ke.defaultPrevented || ke.repeat || ke.isComposing || ke.keyCode === 229) return;
      if (!ke.altKey || !ke.shiftKey || ke.ctrlKey || ke.metaKey) return;
      if (ke.code !== 'Digit0' && ke.key !== '0' && ke.key !== ')') return;
      if (isEditableKeyTarget(ke, doc) || hasOpenModalDialog(doc) || isCleanViewActive(doc)) return;
      ke.preventDefault();
      load(true);
    }

    function onStubOpen(ev: Event): void {
      if (stopped) return;
      ev.preventDefault();
      load(true);
    }

    function onStubApply(ev: Event): void {
      if (stopped) return;
      load(false, (ev as CustomEvent<unknown>).detail);
    }

    if (doc && typeof doc.addEventListener === 'function') {
      stubAttached = true;
      try {
        doc.addEventListener('keydown', onStubKeyDown);
        doc.addEventListener(WORLD_LAB_OPEN_EVENT, onStubOpen);
        doc.addEventListener(WORLD_LAB_APPLY_EVENT, onStubApply);
      } catch {
        stubAttached = false;
      }
    }

    if (isExplicitFlag(app, WORLD_LAB_FLAG)) load(false);

    return () => {
      stopped = true;
      openOnStart = false;
      pendingApplyDetail = undefined;
      detachStub();
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
