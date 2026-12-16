// Lifecycle, keyboard guards, ring-change sync, MutationObserver, and teardown for bare-`/` launchers.
import type { App } from '../../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import { shouldIgnoreDiggingHotkey } from '../digging-hotkey.ts';
import { createBareLauncherDomHelper } from './dom.ts';
import { type BareLaunchContext, executeBareLaunch } from './launch-actions.ts';
import type {
  AttachBareRootLaunchersOptions,
  BareLauncherId,
  BareLauncherRuntimeState,
  BareLauncherStyleHooks,
  BareLaunchersController,
  LaunchOptions,
} from './types.ts';

const NO_ACTIVE_DOC = {} as Document;

export function createBareRootLaunchersController(
  app: App,
  opts: AttachBareRootLaunchersOptions,
  styleHooks: BareLauncherStyleHooks,
): BareLaunchersController {
  const safeOpts: AttachBareRootLaunchersOptions = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const activeFlagNames = safeOpts.activeFlagNames ?? new Set<string>();
  const loaders = safeOpts.loaders ?? {};

  const state: BareLauncherRuntimeState = {
    stopped: false,
    loaded: new Set<BareLauncherId>(),
    inflight: new Map<BareLauncherId, Promise<boolean>>(),
    autopilotCtrl: null,
    craftHandles: null,
    diggingCtrl: null,
    markingsCtrl: null,
    buildingCtrl: null,
    currentCraftTier: 'none',
    craftBarOpen: false,
    activeAutopilotMode: null,
    activeDockHint: '',
    activeDockTool: null,
    craftToggleBtn: null,
    craftBarEl: null,
    craftMetaEl: null,
    craftTierBtns: new Map(),
    craftTierRg: null,
    autopilotGroupEl: null,
    autopilotToggleBtn: null,
    pilotHintEl: null,
    autopilotModeBtns: new Map(),
    autopilotRg: null,
    dockStripEl: null,
    dockHintEl: null,
    dockToolBtns: new Map(),
    dockRg: null,
  };

  let styleAcquired = false;
  let observer: MutationObserver | null = null;
  let ctx: BareLaunchContext;

  const launch = (id: BareLauncherId, launchOpts?: LaunchOptions): Promise<boolean> => {
    const existing = state.inflight.get(id);
    if (existing) return existing;
    const p = executeBareLaunch(ctx, id, launchOpts).finally(() => {
      if (state.inflight.get(id) === p) state.inflight.delete(id);
    });
    state.inflight.set(id, p);
    return p;
  };

  const ui = createBareLauncherDomHelper(state, doc, launch);
  ctx = { app, state, doc, win, activeFlagNames, safeOpts, loaders, ui };

  const injectDomUi = safeOpts.injectDomUi === true;
  if (injectDomUi && doc) {
    styleHooks.acquireStyle(doc);
    styleAcquired = true;
  }

  const onCaptureEscape = (ev: KeyboardEvent): void => {
    if (
      state.stopped ||
      ev.key !== 'Escape' ||
      ev.defaultPrevented ||
      ev.repeat ||
      ev.isComposing ||
      ev.keyCode === 229 ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.shiftKey
    ) {
      return;
    }
    let rawTarget: EventTarget | null = ev.target;
    if (typeof ev.composedPath === 'function') {
      try {
        rawTarget = (ev.composedPath()[0] as EventTarget | undefined) ?? ev.target;
      } catch {
        rawTarget = ev.target;
      }
    }
    if (isEditableKeyTarget(rawTarget, doc ?? NO_ACTIVE_DOC)) return;
    if (doc && hasOpenModalDialog(doc)) return;
    if (state.craftBarOpen) {
      ev.preventDefault();
      ev.stopPropagation();
      state.craftBarOpen = false;
      ui.syncCraftUi();
    }
  };

  const onDigHotkey = (ev: KeyboardEvent): void => {
    if (state.stopped || state.diggingCtrl || activeFlagNames.has('digging')) return;
    if (Array.isArray(app?.flags) && app.flags.length > 0 && !app.flags.includes('digging')) return;
    if (shouldIgnoreDiggingHotkey(ev, doc ?? NO_ACTIVE_DOC)) return;
    ev.preventDefault();
    void launch('digging', { digImmediately: !ev.shiftKey });
  };

  win?.addEventListener('keydown', onCaptureEscape as EventListener, true);
  win?.addEventListener('keydown', onDigHotkey as EventListener);

  let offRingChange: (() => void) | undefined;
  if (typeof app?.onRingChange === 'function') {
    try {
      offRingChange = app.onRingChange(() => {
        if (state.stopped) return;
        state.currentCraftTier = 'none';
        state.activeAutopilotMode = null;
        state.activeDockTool = null;
        state.activeDockHint = '';
        ui.syncCraftUi();
        ui.syncAutopilotUi();
        ui.syncDockUi();
      });
    } catch {
      offRingChange = undefined;
    }
  }

  if (injectDomUi && !ui.mountIntoUi() && doc && typeof MutationObserver !== 'undefined') {
    const root = doc.getElementById('arcward-ui') ?? doc.body ?? doc.documentElement;
    if (root) {
      observer = new MutationObserver(() => {
        if (ui.mountIntoUi() && observer) {
          observer.disconnect();
          observer = null;
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }
  }

  return {
    loaded: state.loaded,
    launch,
    isLoaded(id: BareLauncherId): boolean {
      return state.loaded.has(id);
    },
    getActiveHint(): string {
      return state.activeDockHint;
    },
    stop(): void {
      if (state.stopped) return;
      state.stopped = true;
      try {
        win?.removeEventListener('keydown', onCaptureEscape as EventListener, true);
        win?.removeEventListener('keydown', onDigHotkey as EventListener);
      } catch {
        // Ignore listener removal errors during teardown.
      }
      try {
        offRingChange?.();
      } catch {
        // Ignore ring-change teardown errors.
      }
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // Ignore MutationObserver disconnect errors.
        }
        observer = null;
      }
      for (const fn of [
        () => state.autopilotCtrl?.stop(),
        () => state.craftHandles?.stop(),
        () => state.diggingCtrl?.stop(),
        () => state.markingsCtrl?.stop(),
        () => state.buildingCtrl?.stop(),
      ]) {
        try {
          fn();
        } catch {
          // Isolate teardown errors across lazily loaded controllers.
        }
      }
      state.autopilotCtrl = null;
      state.craftHandles = null;
      state.diggingCtrl = null;
      state.markingsCtrl = null;
      state.buildingCtrl = null;

      ui.teardownDom();

      if (styleAcquired && doc) {
        styleAcquired = false;
        styleHooks.releaseStyle(doc);
      }
    },
  };
}
