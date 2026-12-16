// Unified In-Game Options & Flag Graduation Drawer (`?flags=options-drawer` / Wave 1–3 core).
// Groups controls into World & Visuals, Craft & Exploration, Audio & Captions, and HUD & Comfort,
// persists user choices to `arcward.options.v1` + `arcward.a11y.v1`, runs `apply()`-only flags live
// without page reload, exposes Field Exploration Pack (`#2330`), Closed Habitat (`ends: 'caps',
// bands: 1`), and 3-Land / 3-Window (`ends: 'caps', bands: 6`) switching (`Refs #2219`), and
// respects `#5106` & WCAG 2.2 AA hygiene.
import { parseFlags } from '@arcward/core';
import type { App } from '../app.ts';
import { hasBootConfigure } from '../skeleton/flag-helpers.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { startsOnLowQuality } from '../skeleton/low-start.ts';
import { createOptionsActions } from './boot/actions.ts';
import { buildOptionsDrawerDom } from './boot/dom.ts';
import { bindOptionsDrawerEvents } from './boot/events.ts';
import {
  acquireStyle,
  defaultApplyHabitatSpec,
  emptyOptionsDomRefs,
  HABITAT_CHANGED_EVENT,
  HABITAT_SELECT_EVENT,
  isOptionsCleanViewActive,
  OPTIONS_DRAWER_HOTKEY_LABEL,
  OPTIONS_DRAWER_STYLE_ID,
  readA11yPrefs,
  readHabitatFromSpec,
  safeCall,
  shouldHandleOptionsDrawerEscape,
  shouldToggleOptionsDrawerKey,
} from './boot/helpers.ts';
import { syncOptionsDrawerUi } from './boot/sync-ui.ts';
import type {
  AttachOptionsDrawerOptions,
  HabitatPresetId,
  HabitatSelectDetail,
  OptionsDrawerController,
  OptionsRuntimeState,
} from './boot/types.ts';
import {
  DEFAULT_CAMERA_FOV_DEG,
  loadOptionsPreferences,
  resolveGraduatedBootFlags,
} from './preferences.ts';
import { OPTIONS_DRAWER_CSS } from './styles.ts';

export type {
  AttachOptionsDrawerOptions,
  HabitatPresetId,
  HabitatSelectDetail,
  OptionsDrawerController,
};
export {
  HABITAT_CHANGED_EVENT,
  HABITAT_SELECT_EVENT,
  isOptionsCleanViewActive,
  OPTIONS_DRAWER_CSS,
  OPTIONS_DRAWER_HOTKEY_LABEL,
  OPTIONS_DRAWER_STYLE_ID,
  shouldHandleOptionsDrawerEscape,
  shouldToggleOptionsDrawerKey,
};

const siblingOptionFlagModules = import.meta.glob<FeatureFlag>(
  [
    '../flags/*.ts',
    '!../flags/*.test.ts',
    '!../flags/*.browser.test.ts',
    '!../flags/options-drawer.ts',
  ],
  { eager: true, import: 'default' },
);

function discoverOptionFlags(): FeatureFlag[] {
  const out: FeatureFlag[] = [];
  for (const mod of Object.values(siblingOptionFlagModules)) {
    if (mod && typeof mod === 'object' && typeof mod.name === 'string') {
      out.push(mod);
    }
  }
  return out;
}

/** Attaches the Unified Options Drawer & Wave 1 Graduated Core Controller cleanly to `app`. */
export function attachOptionsDrawer(
  app: App,
  opts: AttachOptionsDrawerOptions = {},
): OptionsDrawerController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = safeOpts.storage;
  if (storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }
  const availableFlags = safeOpts.availableFlags ?? discoverOptionFlags();
  const flagMap = new Map<string, FeatureFlag>();
  for (const f of availableFlags) {
    if (f && typeof f.name === 'string') flagMap.set(f.name, f);
  }
  const applyHabitatSpec = safeOpts.applyHabitatSpec ?? defaultApplyHabitatSpec;

  const initialSearch = win?.location?.search ?? '';
  const urlRequested = parseFlags(initialSearch);
  let coarsePointer = false;
  try {
    coarsePointer = win?.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarsePointer = false;
  }
  const lowStart = startsOnLowQuality(
    initialSearch,
    urlRequested,
    { coarsePointer, storage: storage ?? null, nowMs: Date.now() },
    {
      quality: app?.quality === 'low' ? 'low' : undefined,
      preset: app?.qualityPreset,
    },
  );

  const pendingReloadFlags = new Set<string>();
  const liveStops = new Map<string, () => void>();
  const activeFlagsSet = new Set<string>(Array.isArray(app?.flags) ? app.flags : []);
  const removers: Array<() => void> = [];
  let releaseStyle: (() => void) | null = null;

  const state: OptionsRuntimeState = {
    prefs: loadOptionsPreferences(storage),
    a11yPrefs: readA11yPrefs(storage),
    stopped: false,
    open: false,
    activeCategory: 'all',
    searchQuery: '',
    statusText: 'Changes save automatically in your browser.',
    currentHabitat: readHabitatFromSpec(app?.spec),
    baseOpenSpec: app?.spec?.ends === 'caps' ? undefined : app?.spec,
    preMuteGains: null,
    refs: emptyOptionsDomRefs(),
  };

  let syncUi = (): void => {};
  const actions = createOptionsActions({
    app,
    safeOpts,
    doc,
    win,
    storage,
    state,
    flagMap,
    urlRequested,
    activeFlagsSet,
    pendingReloadFlags,
    liveStops,
    lowStart,
    initialSearch,
    applyHabitatSpec,
    syncUi: () => syncUi(),
  });

  syncUi = () => {
    syncOptionsDrawerUi({
      doc,
      win,
      state,
      urlRequested,
      activeFlagsSet,
      pendingReloadFlags,
      lowStart,
      onToggleOption: (flag) => actions.toggleOption(flag),
      onResetOptionToAuto: (flag) => actions.resetOptionToAuto(flag),
    });
  };

  // Hydrate Wave 1–3 graduated core defaults + persisted live user overrides on boot (respecting no-<flag> opt-outs).
  const graduatedFlags = resolveGraduatedBootFlags(initialSearch, state.prefs, app?.flags ?? []);
  for (const flagName of graduatedFlags) {
    const def = flagMap.get(flagName);
    if (!def || hasBootConfigure(def)) continue;
    actions.applyLiveFlag(flagName);
  }

  // Hydrate persisted non-default FOV into the active app on attach (safe no-op if already matched).
  if (
    state.prefs.fovDeg !== DEFAULT_CAMERA_FOV_DEG ||
    (typeof app?.fovDeg === 'number' && app.fovDeg !== state.prefs.fovDeg)
  ) {
    safeCall(() => app?.setFov?.(state.prefs.fovDeg));
  }

  const setOpen = (next: boolean): void => {
    if (state.stopped) return;
    const want = Boolean(next);
    if (state.open === want) return;
    state.open = want;
    const dialogEl = state.refs.dialogEl;
    if (dialogEl) {
      if (state.open) {
        syncUi();
        state.refs.chromeCapsHandle?.onOpen();
        if (typeof dialogEl.showModal === 'function') {
          try {
            if (!dialogEl.open) dialogEl.showModal();
          } catch {
            dialogEl.setAttribute('open', '');
          }
        } else {
          dialogEl.setAttribute('open', '');
        }
        safeCall(() => state.refs.searchInputEl?.focus?.());
      } else {
        if (dialogEl.open) {
          if (typeof dialogEl.close === 'function') dialogEl.close();
          else dialogEl.removeAttribute('open');
        }
        if (!isOptionsCleanViewActive(doc)) {
          safeCall(() => state.refs.triggerBtn?.focus?.());
        }
      }
    }
    syncUi();
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);
    buildOptionsDrawerDom({
      app,
      doc,
      win,
      storage,
      state,
      lowStart,
      initialSearch,
      removers,
      navigateOverride: safeOpts.navigate,
      onSetOpen: setOpen,
      onToggleFieldPack: () => actions.toggleFieldPack(),
      onToggleRingTravelPack: () => actions.toggleRingTravelPack(),
      onResetDefaults: () => actions.resetDefaults(),
      onApplyReload: () => actions.applyReload(),
      onSelectHabitat: actions.selectHabitat,
      onToggleMute: () => actions.toggleMute(),
      onCommitA11y: actions.commitA11yPatch,
      onSetFovDeg: actions.setFovDeg,
      syncUi,
    });
    if (state.refs.dialogEl) {
      bindOptionsDrawerEvents({
        doc,
        win,
        dialog: state.refs.dialogEl,
        state,
        urlRequested,
        activeFlagsSet,
        removers,
        onSetOpen: setOpen,
        onSelectHabitat: actions.selectHabitat,
        onToggleOption: actions.toggleOption,
        syncUi,
      });
    }
    syncUi();
  }

  const offRing = app?.onRingChange?.((u) => {
    if (state.stopped) return;
    state.currentHabitat = readHabitatFromSpec(u?.spec);
    if (u?.spec && u.spec.ends !== 'caps') {
      state.baseOpenSpec = u.spec;
    }
    syncUi();
  });

  return {
    get open() {
      return state.open && !state.stopped;
    },
    get habitat() {
      return state.currentHabitat;
    },
    get pendingReloadCount() {
      return pendingReloadFlags.size;
    },
    setOpen,
    toggleOption: actions.toggleOption,
    resetOptionToAuto: actions.resetOptionToAuto,
    toggleFieldPack: actions.toggleFieldPack,
    toggleRingTravelPack: actions.toggleRingTravelPack,
    selectHabitat: actions.selectHabitat,
    setFovDeg: actions.setFovDeg,
    resetDefaults: actions.resetDefaults,
    applyReload: actions.applyReload,
    readPreferences: () => state.prefs,
    stop() {
      if (state.stopped) return;
      state.stopped = true;
      state.open = false;
      safeCall(offRing);
      for (const flagName of [...liveStops.keys()]) {
        actions.stopLiveFlag(flagName);
      }
      for (const fn of removers.splice(0).reverse()) {
        safeCall(fn);
      }
      safeCall(releaseStyle);
      releaseStyle = null;
      state.refs = emptyOptionsDomRefs();
    },
  };
}
