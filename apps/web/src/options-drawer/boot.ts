// Unified In-Game Options & Flag Graduation Drawer (`?flags=options-drawer` / Wave 1–3 core).
// Groups controls into World & Visuals, Craft & Exploration, Audio & Captions, and HUD & Comfort,
// persists user choices to `arcward.options.v1` + `arcward.a11y.v1`, runs `apply()`-only flags live
// without page reload, exposes Field Exploration Pack (`#2330`), Closed Habitat (`ends: 'caps',
// bands: 1`), and 3-Land / 3-Window (`ends: 'caps', bands: 6`) switching (`Refs #2219`), and
// respects `#5106` & WCAG 2.2 AA hygiene.
import {
  PROTOCOL_VERSION,
  parseFlags,
  type Quality,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  DEFAULT_A11Y_PREFERENCES,
  formatShortcut,
  normalizeA11yPreferences,
} from '@arcward/ui';
import type { App } from '../app.ts';
import {
  attachOptionsChromeCaps,
  type ChromeCapsTriggerHandle,
} from '../chrome-caps/ui-triggers.ts';
import { buildFlagHubUrl } from '../flag-hub/url.ts';
import { appendKeptQueryExtras } from '../instant-class-switch/transform.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { PERF_PROFILER_FLAG } from '../perf-profiler/model.ts';
import { PERF_HUD_CHANGE_EVENT, type PerfHudChangeDetail } from '../perf-profiler/toggle.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { startsOnLowQuality } from '../skeleton/low-start.ts';
import { navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import { timeForT } from '../world.ts';
import { renderLifeDensityControl } from './life-density.ts';
import {
  clearOptionOverride,
  describeOptionControlState,
  getOptionVisualGuidance,
} from './living-ring-guidance.ts';
import {
  appendOptionGuidanceMarkup,
  renderLivingRingGuideSection,
} from './living-ring-guide-dom.ts';
import { LIVING_RING_OPTION_SET } from './packs.ts';
import { OPTIONS_DRAWER_CSS } from './styles.ts';

export { OPTIONS_DRAWER_CSS };

import {
  buildFieldPackOverrides,
  buildOptionsReloadFlagList,
  CAMERA_FOV_CHANGE_EVENT,
  clampCameraFovDeg,
  countOptionsByCategory,
  countRingTravelPackEnabled,
  DEFAULT_CAMERA_FOV_DEG,
  DEFAULT_OPTIONS_PREFERENCES,
  FIELD_EXPLORATION_PACK_FLAGS,
  filterOptionCatalog,
  isFieldPackFullyEnabled,
  isLivingRingOptedOutByUmbrella,
  isOptionOptedOut,
  isRingTravelPackEnabled,
  loadOptionsPreferences,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
  OPTION_CATEGORIES,
  OPTION_TOGGLE_CATALOG,
  type OptionCategoryId,
  type OptionsPreferences,
  type OptionToggleDefinition,
  RING_TRAVEL_PACK_FLAGS,
  resolveEffectiveOptionEnabled,
  resolveGraduatedBootFlags,
  saveOptionsPreferences,
  setRingTravelPackEnabled,
} from './preferences.ts';

export const OPTIONS_DRAWER_STYLE_ID = 'aw-options-drawer-style';
export const OPTIONS_DRAWER_HOTKEY_LABEL = 'Alt+Shift+,';
export const HABITAT_SELECT_EVENT = 'arcward:select-habitat';
export const HABITAT_CHANGED_EVENT = 'arcward:habitat-changed';

export type HabitatPresetId = 'open' | 'closed-habitat' | 'banded-habitat';

export interface HabitatSelectDetail {
  readonly presetId: HabitatPresetId;
  readonly ends: 'rim' | 'caps';
  readonly bands: number;
}

export interface OptionsDrawerController {
  readonly open: boolean;
  readonly habitat: HabitatPresetId;
  readonly pendingReloadCount: number;
  setOpen(open: boolean): void;
  toggleOption(flag: string, enabled?: boolean): boolean;
  resetOptionToAuto(flag: string): boolean;
  toggleFieldPack(enabled?: boolean): boolean;
  toggleRingTravelPack(enabled?: boolean): boolean;
  selectHabitat(presetId: HabitatPresetId): Promise<boolean>;
  setFovDeg(fovDeg: number): number;
  resetDefaults(): void;
  applyReload(): string;
  readPreferences(): OptionsPreferences;
  stop(): void;
}

export interface AttachOptionsDrawerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly availableFlags?: readonly FeatureFlag[];
  readonly navigate?: (url: string) => void;
  readonly applyHabitatSpec?: (
    base: RingSpec,
    presetId: 'closed-habitat' | 'banded-habitat',
  ) => Promise<RingSpec> | RingSpec;
}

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

const styleRefCounts = new WeakMap<Document, number>();

function acquireStyle(doc: Document): () => void {
  const host = doc.head ?? doc.documentElement;
  if (!host || typeof doc.createElement !== 'function') return () => {};
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (count === 0 && !doc.getElementById?.(OPTIONS_DRAWER_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = OPTIONS_DRAWER_STYLE_ID;
    style.textContent = OPTIONS_DRAWER_CSS;
    host.appendChild(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const prev = styleRefCounts.get(doc) ?? 0;
    const next = Math.max(0, prev - 1);
    if (next === 0) {
      styleRefCounts.delete(doc);
      doc.getElementById?.(OPTIONS_DRAWER_STYLE_ID)?.remove?.();
    } else {
      styleRefCounts.set(doc, next);
    }
  };
}

/**
 * Hides the bare-`@arcward/ui` Options pill inside `#arcward-ui` while `options-drawer` is mounted
 * so two Options triggers never compete or intercept pointer clicks (#6030), and restores its prior
 * `[hidden]` state on teardown.
 */
function suppressSkeletonOptionsPills(doc: Document, win: Window | null | undefined): () => void {
  const suppressed = new Map<HTMLElement, { hadHiddenAttr: boolean; prevHidden: boolean }>();

  const suppressEl = (el: HTMLElement | null | undefined): void => {
    if (!el || suppressed.has(el)) return;
    const hadHiddenAttr =
      typeof el.hasAttribute === 'function' ? el.hasAttribute('hidden') : Boolean(el.hidden);
    const prevHidden = Boolean(el.hidden);
    suppressed.set(el, { hadHiddenAttr, prevHidden });
    el.hidden = true;
    try {
      el.setAttribute?.('data-aw-suppressed-by', 'options-drawer');
    } catch {
      // Ignore read-only stub elements.
    }
  };

  const walkFallback = (node: Element | null | undefined): void => {
    if (!node) return;
    if (node.classList?.contains?.('aw-p-options')) {
      suppressEl(node as HTMLElement);
    }
    const ch = (node as { children?: ArrayLike<Element> }).children;
    if (!ch) return;
    for (let i = 0; i < ch.length; i++) {
      walkFallback(ch[i]);
    }
  };

  const scan = (): void => {
    if (typeof doc.querySelectorAll === 'function') {
      try {
        const list = doc.querySelectorAll(
          '#arcward-ui .aw-panel.aw-p-options, .aw-ui .aw-panel.aw-p-options',
        );
        for (let i = 0; i < list.length; i++) {
          suppressEl(list[i] as HTMLElement);
        }
      } catch {
        // Fallback below for lightweight test stubs.
      }
    }
    const uiRoot = doc.getElementById?.('arcward-ui');
    if (uiRoot) walkFallback(uiRoot);
  };

  scan();

  const ObserverCtor =
    (win as (Window & { MutationObserver?: typeof MutationObserver }) | null | undefined)
      ?.MutationObserver ?? globalThis.MutationObserver;
  let observedUiRoot: Element | null = null;
  let uiObserver: MutationObserver | null = null;
  let bodyObserver: MutationObserver | null = null;

  const ensureUiObserver = (): void => {
    if (typeof ObserverCtor !== 'function') return;
    const uiRoot = doc.getElementById?.('arcward-ui') ?? null;
    if (uiRoot === observedUiRoot) return;
    uiObserver?.disconnect();
    uiObserver = null;
    observedUiRoot = uiRoot;
    if (!uiRoot) return;
    try {
      const observer = new ObserverCtor(() => scan());
      observer.observe(uiRoot, { childList: true, subtree: true });
      uiObserver = observer;
    } catch {
      uiObserver = null;
    }
  };

  ensureUiObserver();
  if (typeof ObserverCtor === 'function' && doc.body) {
    try {
      const observer = new ObserverCtor(() => {
        scan();
        ensureUiObserver();
      });
      observer.observe(doc.body, { childList: true });
      bodyObserver = observer;
    } catch {
      bodyObserver = null;
    }
  }

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    bodyObserver?.disconnect();
    uiObserver?.disconnect();
    bodyObserver = null;
    uiObserver = null;
    observedUiRoot = null;
    for (const [el, prev] of suppressed.entries()) {
      try {
        el.removeAttribute?.('data-aw-suppressed-by');
        if (!prev.hadHiddenAttr) el.removeAttribute?.('hidden');
        el.hidden = prev.prevHidden;
      } catch {
        // Ignore detached/stub elements.
      }
    }
    suppressed.clear();
  };
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate external handler errors.
  }
}

function dispatchDocEvent(doc: Document | undefined, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const ev =
      typeof CustomEvent === 'function'
        ? new CustomEvent(type, { detail })
        : ({ type, detail } as unknown as Event);
    doc.dispatchEvent(ev);
  } catch {
    // Ignore dispatch errors on stub documents.
  }
}

export function isOptionsCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (isCleanViewActive(doc)) return true;
  if (doc.body?.classList?.contains?.('aw-clean')) return true;
  return false;
}

function hasOtherOpenModal(doc: Document | undefined, ownDialog: Element | null): boolean {
  if (!doc) return false;
  if (typeof doc.querySelector === 'function') {
    try {
      const dlg = doc.querySelector('dialog[open]');
      if (dlg && dlg !== ownDialog) return true;
    } catch {
      // Ignore query failures.
    }
  }
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = doc.querySelectorAll('[aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        const el = modals[i];
        if (!el || (ownDialog && (el === ownDialog || ownDialog.contains?.(el)))) continue;
        return true;
      }
      return false;
    } catch {
      // Fallback below.
    }
  }
  return hasOpenModalDialog(doc);
}

/** Guards collision-free `Alt+Shift+,` toggle hotkey against IME 229, repeats, editables, other modals & Clean View. */
export function shouldToggleOptionsDrawerKey(
  e: KeyboardEvent,
  doc: Document | undefined,
  ownDialog: Element | null = null,
): boolean {
  if (!e || !doc) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== 'Comma' && e.key !== '<' && e.key !== ',') return false;
  if (isEditableKeyTarget(e.target, doc)) return false;
  if (isOptionsCleanViewActive(doc)) return false;
  if (hasOtherOpenModal(doc, ownDialog)) return false;
  return true;
}

/** Guards `Escape` while Options Drawer is open against IME 229, modifiers, Clean View, and higher modals. */
export function shouldHandleOptionsDrawerEscape(
  e: KeyboardEvent,
  doc: Document | undefined,
  ownDialog: Element | null,
): boolean {
  if (!e || !doc) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (e.code !== 'Escape' && e.key !== 'Escape') return false;
  if (isOptionsCleanViewActive(doc)) return false;
  if (hasOtherOpenModal(doc, ownDialog)) return false;
  return true;
}

function readHabitatFromSpec(spec: Pick<RingSpec, 'ends' | 'bands'> | undefined): HabitatPresetId {
  if (spec?.ends !== 'caps') return 'open';
  return (spec.bands ?? 1) >= 2 ? 'banded-habitat' : 'closed-habitat';
}

function readA11yPrefs(storage: Pick<Storage, 'getItem'> | null | undefined): A11yPreferences {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_A11Y_PREFERENCES;
  try {
    const raw = storage.getItem(A11Y_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_A11Y_PREFERENCES;
    return normalizeA11yPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_A11Y_PREFERENCES;
  }
}

function writeA11yPrefs(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  prefs: A11yPreferences,
): void {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(A11Y_SETTINGS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private-mode throws.
  }
}

async function defaultApplyHabitatSpec(
  base: RingSpec,
  presetId: 'closed-habitat' | 'banded-habitat',
): Promise<RingSpec> {
  const { buildOneillCylinderRingSpec } = await import('./oneill-spec.ts');
  return buildOneillCylinderRingSpec(
    base,
    presetId === 'banded-habitat' ? 'banded-cylinder' : 'closed-cylinder',
  );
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
  let prefs = loadOptionsPreferences(storage);
  let a11yPrefs = readA11yPrefs(storage);
  let stopped = false;
  let open = false;
  let activeCategory: OptionCategoryId | 'all' = 'all';
  let searchQuery = '';
  let statusText = 'Changes save automatically in your browser.';
  let currentHabitat: HabitatPresetId = readHabitatFromSpec(app?.spec);
  let baseOpenSpec: RingSpec | undefined = app?.spec?.ends === 'caps' ? undefined : app?.spec;
  let preMuteGains: { ambienceGain: number; effectsGain: number } | null = null;
  const pendingReloadFlags = new Set<string>();
  const liveStops = new Map<string, () => void>();
  const activeFlagsSet = new Set<string>(Array.isArray(app?.flags) ? app.flags : []);
  const removers: Array<() => void> = [];

  const applyLiveFlag = (flagName: string): boolean => {
    if (stopped || liveStops.has(flagName) || activeFlagsSet.has(flagName)) return false;
    const def = flagMap.get(flagName);
    if (!def || typeof def.apply !== 'function') return false;
    try {
      const off = def.apply(app);
      liveStops.set(flagName, typeof off === 'function' ? off : () => {});
      activeFlagsSet.add(flagName);
      return true;
    } catch (err) {
      obs.error(err, { kind: 'options-drawer.apply', flag: flagName });
      return false;
    }
  };

  const stopLiveFlag = (flagName: string): boolean => {
    const off = liveStops.get(flagName);
    if (!off) return false;
    liveStops.delete(flagName);
    activeFlagsSet.delete(flagName);
    safeCall(off);
    return true;
  };

  // Hydrate Wave 1–3 graduated core defaults + persisted live user overrides on boot (respecting no-<flag> opt-outs).
  const graduatedFlags = resolveGraduatedBootFlags(initialSearch, prefs, app?.flags ?? []);
  for (const flagName of graduatedFlags) {
    const def = flagMap.get(flagName);
    if (!def || typeof def.configure === 'function') continue;
    applyLiveFlag(flagName);
  }

  let triggerBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  let fieldPackBtnRef: HTMLButtonElement | null = null;
  let ringTravelPackBtnRef: HTMLButtonElement | null = null;
  let ringTravelPackBadgeEl: HTMLElement | null = null;
  let listEl: HTMLUListElement | null = null;
  let reloadBannerEl: HTMLElement | null = null;
  let reloadBtnEl: HTMLButtonElement | null = null;
  let reloadLabelEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let releaseStyle: (() => void) | null = null;
  const tabButtons = new Map<OptionCategoryId | 'all', HTMLButtonElement>();
  const tabBadgeEls = new Map<OptionCategoryId | 'all', HTMLElement>();
  const habitatButtons = new Map<HabitatPresetId, HTMLButtonElement>();
  const a11yToggleButtons = new Map<string, HTMLButtonElement>();
  let muteBtnRef: HTMLButtonElement | null = null;
  let uiScaleSliderEl: HTMLInputElement | null = null;
  let uiScaleValueEl: HTMLElement | null = null;
  let fovSliderEl: HTMLInputElement | null = null;
  let fovValueEl: HTMLElement | null = null;
  let fovResetBtnEl: HTMLButtonElement | null = null;
  let captionScaleSliderEl: HTMLInputElement | null = null;
  let captionScaleValueEl: HTMLElement | null = null;
  let ambienceSliderEl: HTMLInputElement | null = null;
  let ambienceValueEl: HTMLElement | null = null;
  let effectsSliderEl: HTMLInputElement | null = null;
  let effectsValueEl: HTMLElement | null = null;
  let uiVolSliderEl: HTMLInputElement | null = null;
  let uiVolValueEl: HTMLElement | null = null;
  let quickWorldBoxEl: HTMLElement | null = null;
  let quickAudioBoxEl: HTMLElement | null = null;
  let quickComfortBoxEl: HTMLElement | null = null;
  let chromeCapsHandle: ChromeCapsTriggerHandle | null = null;

  const commitA11yPatch = (patch: Partial<A11yPreferences>): void => {
    a11yPrefs = normalizeA11yPreferences({ ...a11yPrefs, ...patch });
    writeA11yPrefs(storage, a11yPrefs);
    dispatchDocEvent(doc, A11Y_SETTINGS_CHANGE_EVENT, { preferences: { ...a11yPrefs } });
  };

  const setFovDeg = (nextDeg: number): number => {
    const clamped = clampCameraFovDeg(nextDeg);
    prefs = { ...prefs, fovDeg: clamped };
    saveOptionsPreferences(prefs, storage);
    safeCall(() => app?.setFov?.(clamped));
    dispatchDocEvent(doc, CAMERA_FOV_CHANGE_EVENT, { fovDeg: clamped });
    statusText =
      clamped === DEFAULT_CAMERA_FOV_DEG
        ? `Field of View reset to ${DEFAULT_CAMERA_FOV_DEG}°.`
        : `Field of View set to ${clamped}°.`;
    syncUi();
    return clamped;
  };

  // Hydrate persisted non-default FOV into the active app on attach (safe no-op if already matched).
  if (
    prefs.fovDeg !== DEFAULT_CAMERA_FOV_DEG ||
    (typeof app?.fovDeg === 'number' && app.fovDeg !== prefs.fovDeg)
  ) {
    safeCall(() => app?.setFov?.(prefs.fovDeg));
  }

  const toggleMute = (wantMuted?: boolean): void => {
    const nextMuted = wantMuted ?? !prefs.audioMuted;
    if (nextMuted === prefs.audioMuted) return;
    prefs = { ...prefs, audioMuted: nextMuted };
    saveOptionsPreferences(prefs, storage);
    if (nextMuted) {
      preMuteGains = {
        ambienceGain: a11yPrefs.ambienceGain > 0 ? a11yPrefs.ambienceGain : 1,
        effectsGain: a11yPrefs.effectsGain > 0 ? a11yPrefs.effectsGain : 1,
      };
      commitA11yPatch({ ambienceGain: 0, effectsGain: 0 });
      statusText = 'Soundscape muted.';
    } else {
      const restore = preMuteGains ?? { ambienceGain: 1, effectsGain: 1 };
      preMuteGains = null;
      commitA11yPatch({
        ambienceGain: restore.ambienceGain,
        effectsGain: restore.effectsGain,
      });
      statusText = 'Soundscape unmuted.';
    }
    syncUi();
  };

  const selectHabitat = async (presetId: HabitatPresetId): Promise<boolean> => {
    if (stopped || !app?.spec || typeof app.updateRing !== 'function') {
      currentHabitat = presetId;
      syncUi();
      return false;
    }
    if (!baseOpenSpec && app.spec.ends !== 'caps') {
      baseOpenSpec = app.spec;
    }
    const base = baseOpenSpec ?? app.spec;
    const nextSpec = presetId === 'open' ? base : await applyHabitatSpec(base, presetId);
    if (stopped) return false;
    let curView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    try {
      curView = app.readCurrentView?.() ?? null;
    } catch {
      curView = null;
    }
    const spawn: RingPos =
      presetId === 'open' && curView
        ? { ...curView.pos }
        : presetId === 'banded-habitat'
          ? {
              ts0: Math.floor(nextSpec.circumferenceM / 12 / TILE_BASE_M),
              s: (nextSpec.circumferenceM / 12) % TILE_BASE_M,
              u: -2_000,
              h: 1_400,
            }
          : { ts0: 0, s: 0, u: 0, h: 2_200 };
    const look: readonly [number, number] =
      presetId === 'open' && curView
        ? curView.look
        : presetId === 'banded-habitat'
          ? [Math.PI / 2, 0.14]
          : [Math.PI / 2, 0.06];
    const dayFrac = app.address?.t ?? 0.42;
    const timeS = timeForT(nextSpec, spawn, dayFrac);
    const mode = presetId === 'open' ? (curView?.mode ?? 'fly') : 'fly';

    app.updateRing({
      spec: nextSpec,
      address: app.address,
      spawn,
      look,
      timeS,
      altM: spawn.h,
      mode,
      fromClass: app.spec.ringClass,
      toClass: nextSpec.ringClass,
      keepView: false,
    });
    if (presetId !== 'open') {
      app.sim?.send?.({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    currentHabitat = presetId;
    const detail: HabitatSelectDetail = {
      presetId,
      ends: presetId === 'open' ? 'rim' : 'caps',
      bands: presetId === 'banded-habitat' ? 6 : 1,
    };
    dispatchDocEvent(doc, HABITAT_CHANGED_EVENT, detail);
    statusText =
      presetId === 'open'
        ? 'Switched to Open Ring.'
        : presetId === 'banded-habitat'
          ? 'Switched to 3-Land / 3-Window Habitat (ends: caps, bands: 6).'
          : 'Switched to Closed Habitat (ends: caps, bands: 1).';
    syncUi();
    return true;
  };

  const toggleOption = (flagName: string, explicit?: boolean): boolean => {
    if (stopped) return false;
    const currentlyOn = resolveEffectiveOptionEnabled(
      flagName,
      prefs,
      urlRequested,
      activeFlagsSet,
      { lowStart, pendingReloadFlags },
    );
    const nextOn = explicit ?? !currentlyOn;
    prefs = {
      ...prefs,
      flagOverrides: {
        ...prefs.flagOverrides,
        [flagName]: nextOn,
      },
    };
    saveOptionsPreferences(prefs, storage);

    const entry = OPTION_TOGGLE_CATALOG.find((item) => item.flag === flagName);
    const def = flagMap.get(flagName);
    const needsReload =
      entry?.applyMode === 'reload' || (def && typeof def.configure === 'function');

    if (!needsReload) {
      if (nextOn) {
        if (flagMap.has(flagName)) {
          applyLiveFlag(flagName);
          pendingReloadFlags.delete(flagName);
          statusText = `${entry?.label ?? flagName} enabled live.`;
        } else {
          pendingReloadFlags.delete(flagName);
          statusText = `${entry?.label ?? flagName} enabled (saved for next boot).`;
        }
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
        pendingReloadFlags.delete(flagName);
        statusText = `${entry?.label ?? flagName} disabled live.`;
      } else if (activeFlagsSet.has(flagName)) {
        pendingReloadFlags.add(flagName);
        statusText = `${entry?.label ?? flagName} saved — click Apply & Reload to disable boot-loaded feature.`;
      } else {
        pendingReloadFlags.delete(flagName);
        statusText = `${entry?.label ?? flagName} disabled.`;
      }
    } else {
      pendingReloadFlags.add(flagName);
      statusText = `${entry?.label ?? flagName} saved — click Apply & Reload to switch worker passes.`;
    }
    obs.event('options.toggle', { flag: flagName, enabled: nextOn });
    syncUi();
    return nextOn;
  };

  const resetOptionToAuto = (flagName: string): boolean => {
    if (stopped) return false;
    prefs = clearOptionOverride(prefs, flagName);
    saveOptionsPreferences(prefs, storage);
    const entry = OPTION_TOGGLE_CATALOG.find((item) => item.flag === flagName);
    const def = flagMap.get(flagName);
    const needsReload =
      entry?.applyMode === 'reload' || (def && typeof def.configure === 'function');
    const hasUrlPin = urlRequested.has(flagName) || isOptionOptedOut(urlRequested, flagName);
    const nextAuto =
      resolveEffectiveOptionEnabled(flagName, prefs, new Set(), new Set(), { lowStart }) &&
      !(
        LIVING_RING_OPTION_SET.has(flagName) &&
        isLivingRingOptedOutByUmbrella(urlRequested, flagName)
      );
    const differsFromBoot = nextAuto !== activeFlagsSet.has(flagName);

    if (!needsReload) {
      if (nextAuto) {
        if (flagMap.has(flagName) && !activeFlagsSet.has(flagName)) applyLiveFlag(flagName);
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
      }
      if (hasUrlPin || (!nextAuto && activeFlagsSet.has(flagName))) {
        pendingReloadFlags.add(flagName);
      } else {
        pendingReloadFlags.delete(flagName);
      }
      statusText = pendingReloadFlags.has(flagName)
        ? `${entry?.label ?? flagName} set to Automatic (${nextAuto ? 'On' : 'Off'}) — click Apply & Reload.`
        : `${entry?.label ?? flagName} returned to Automatic (${nextAuto ? 'On' : 'Off'}).`;
    } else {
      if (hasUrlPin || differsFromBoot) pendingReloadFlags.add(flagName);
      else pendingReloadFlags.delete(flagName);
      statusText = pendingReloadFlags.has(flagName)
        ? `${entry?.label ?? flagName} set to Automatic (${nextAuto ? 'On' : 'Off'}) — click Apply & Reload.`
        : `${entry?.label ?? flagName} returned to Automatic (${nextAuto ? 'On' : 'Off'}).`;
    }
    obs.event('options.auto', { flag: flagName, automaticEnabled: nextAuto });
    syncUi();
    return nextAuto;
  };

  const toggleFieldPack = (explicit?: boolean): boolean => {
    if (stopped) return false;
    const currentlyAllOn = isFieldPackFullyEnabled(prefs, urlRequested, activeFlagsSet);
    const nextOn = explicit ?? !currentlyAllOn;
    prefs = buildFieldPackOverrides(prefs, nextOn);
    saveOptionsPreferences(prefs, storage);

    let liveCount = 0;
    for (const flagName of FIELD_EXPLORATION_PACK_FLAGS) {
      if (nextOn) {
        if (flagMap.has(flagName)) {
          if (applyLiveFlag(flagName) || liveStops.has(flagName) || activeFlagsSet.has(flagName)) {
            liveCount += 1;
          }
        }
        pendingReloadFlags.delete(flagName);
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
        pendingReloadFlags.delete(flagName);
      } else if (activeFlagsSet.has(flagName)) {
        pendingReloadFlags.add(flagName);
      } else {
        pendingReloadFlags.delete(flagName);
      }
    }

    statusText = nextOn
      ? `Field Exploration Pack enabled (${liveCount}/${FIELD_EXPLORATION_PACK_FLAGS.length} live).`
      : 'Field Exploration Pack disabled.';
    obs.event('options.field-pack', { enabled: nextOn, liveCount });
    syncUi();
    return nextOn;
  };

  const toggleRingTravelPack = (explicit?: boolean): boolean => {
    if (stopped) return false;
    const currentlyAllOn = isRingTravelPackEnabled(prefs, urlRequested, activeFlagsSet);
    const nextOn = explicit ?? !currentlyAllOn;
    prefs = setRingTravelPackEnabled(prefs, nextOn);
    saveOptionsPreferences(prefs, storage);

    let liveCount = 0;
    for (const flagName of RING_TRAVEL_PACK_FLAGS) {
      const def = flagMap.get(flagName);
      if (nextOn) {
        if (def && typeof def.configure !== 'function') {
          if (applyLiveFlag(flagName) || liveStops.has(flagName) || activeFlagsSet.has(flagName)) {
            liveCount += 1;
          }
          pendingReloadFlags.delete(flagName);
        } else if (def && typeof def.configure === 'function') {
          pendingReloadFlags.add(flagName);
        } else if (activeFlagsSet.has(flagName)) {
          liveCount += 1;
          pendingReloadFlags.delete(flagName);
        } else {
          pendingReloadFlags.delete(flagName);
        }
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
        pendingReloadFlags.delete(flagName);
      } else if (activeFlagsSet.has(flagName)) {
        pendingReloadFlags.add(flagName);
      } else {
        pendingReloadFlags.delete(flagName);
      }
    }

    statusText = nextOn
      ? `Ring Travel Pack enabled (${liveCount}/${RING_TRAVEL_PACK_FLAGS.length} live).`
      : 'Ring Travel Pack disabled.';
    obs.event('options.ring-travel-pack', { enabled: nextOn, liveCount });
    syncUi();
    return nextOn;
  };

  const applyReload = (): string => {
    const search = win?.location?.search ?? '';
    const nextFlags = buildOptionsReloadFlagList(search, app?.flags ?? [], prefs, {
      lowStart,
      pendingReloadFlags,
    });
    const baseUrl = buildFlagHubUrl(
      app,
      nextFlags,
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search,
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    let currentParams: URLSearchParams;
    try {
      currentParams = new URLSearchParams(search);
    } catch {
      currentParams = new URLSearchParams();
    }
    const baseOut = appendKeptQueryExtras(baseUrl, {
      telemetry: currentParams.get('telemetry'),
      quality: currentParams.get('q'),
      tour: currentParams.get('tour') === '1',
      hash: win?.location?.hash ?? '',
    });
    const densityParam = currentParams.get('lifeDensity');
    let url = baseOut;
    if (densityParam === 'minimal' || densityParam === 'serene' || densityParam === 'rich') {
      const parsedOut = new URL(baseOut, 'https://arcward.app');
      parsedOut.searchParams.set('lifeDensity', densityParam);
      url = `${parsedOut.pathname}${parsedOut.search}${parsedOut.hash}`;
    }
    if (typeof safeOpts.navigate === 'function') {
      safeOpts.navigate(url);
    } else navigateRingUrl(url, { app, win });
    return url;
  };

  let resetDensity: (() => void) | undefined;
  const resetDefaults = (): void => {
    prefs = DEFAULT_OPTIONS_PREFERENCES;
    if (resetDensity) resetDensity();
    else saveOptionsPreferences(prefs, storage);
    safeCall(() => app?.setFov?.(DEFAULT_CAMERA_FOV_DEG));
    dispatchDocEvent(doc, CAMERA_FOV_CHANGE_EVENT, { fovDeg: DEFAULT_CAMERA_FOV_DEG });
    for (const flagName of [...liveStops.keys()]) {
      if (!activeFlagsSet.has(flagName)) continue;
      stopLiveFlag(flagName);
    }
    for (const flagName of resolveGraduatedBootFlags(initialSearch, prefs, app?.flags ?? [])) {
      const def = flagMap.get(flagName);
      if (def && typeof def.configure !== 'function') applyLiveFlag(flagName);
    }
    pendingReloadFlags.clear();
    statusText = 'Restored default core options.';
    syncUi();
  };

  function syncUi(): void {
    if (stopped) return;
    const categoryCounts = countOptionsByCategory(searchQuery);
    for (const [cat, btn] of tabButtons) {
      btn.setAttribute('aria-selected', cat === activeCategory ? 'true' : 'false');
      const badge = tabBadgeEls.get(cat);
      if (badge) badge.textContent = String(categoryCounts[cat] ?? 0);
    }
    if (fieldPackBtnRef) {
      const packOn = isFieldPackFullyEnabled(prefs, urlRequested, activeFlagsSet);
      fieldPackBtnRef.setAttribute('aria-pressed', packOn ? 'true' : 'false');
    }
    if (ringTravelPackBtnRef) {
      const travelOn = isRingTravelPackEnabled(prefs, urlRequested, activeFlagsSet);
      const travelActive = countRingTravelPackEnabled(prefs, urlRequested, activeFlagsSet);
      ringTravelPackBtnRef.setAttribute('aria-pressed', travelOn ? 'true' : 'false');
      ringTravelPackBtnRef.setAttribute(
        'aria-label',
        `Ring Travel Pack (All ${RING_TRAVEL_PACK_FLAGS.length}): ${travelActive} of ${RING_TRAVEL_PACK_FLAGS.length} enabled`,
      );
      if (ringTravelPackBadgeEl) {
        ringTravelPackBadgeEl.textContent = `${travelActive}/${RING_TRAVEL_PACK_FLAGS.length}`;
      }
    }
    for (const [id, btn] of habitatButtons) {
      btn.setAttribute('aria-pressed', id === currentHabitat ? 'true' : 'false');
    }
    if (muteBtnRef) {
      muteBtnRef.setAttribute('aria-pressed', prefs.audioMuted ? 'true' : 'false');
      muteBtnRef.textContent = prefs.audioMuted ? 'Muted (Unmute)' : 'Sound: On (Mute)';
    }
    if (uiScaleSliderEl && uiScaleValueEl) {
      const pct = Math.round(a11yPrefs.uiScale * 100);
      uiScaleSliderEl.value = String(pct);
      uiScaleValueEl.textContent = `${pct}%`;
    }
    if (fovSliderEl && fovValueEl) {
      fovSliderEl.value = String(prefs.fovDeg);
      fovValueEl.textContent = `${prefs.fovDeg}°`;
    }
    if (fovResetBtnEl) {
      fovResetBtnEl.disabled = prefs.fovDeg === DEFAULT_CAMERA_FOV_DEG;
    }
    if (captionScaleSliderEl && captionScaleValueEl) {
      const pct = Math.round(a11yPrefs.captionScale * 100);
      captionScaleSliderEl.value = String(pct);
      captionScaleValueEl.textContent = `${pct}%`;
    }
    if (ambienceSliderEl && ambienceValueEl) {
      const pct = Math.round(a11yPrefs.ambienceGain * 100);
      ambienceSliderEl.value = String(pct);
      ambienceValueEl.textContent = `${pct}%`;
    }
    if (effectsSliderEl && effectsValueEl) {
      const pct = Math.round(a11yPrefs.effectsGain * 100);
      effectsSliderEl.value = String(pct);
      effectsValueEl.textContent = `${pct}%`;
    }
    if (uiVolSliderEl && uiVolValueEl) {
      const pct = Math.round(a11yPrefs.uiGain * 100);
      uiVolSliderEl.value = String(pct);
      uiVolValueEl.textContent = `${pct}%`;
    }
    const a11yMap: Record<string, boolean> = {
      monoAudio: a11yPrefs.monoAudio,
      highContrast: a11yPrefs.highContrast,
      reducedMotion: a11yPrefs.reducedMotion,
      softenFlashes: a11yPrefs.softenFlashes,
      holdToToggleInput: Boolean(a11yPrefs.holdToToggleInput),
    };
    for (const [key, btn] of a11yToggleButtons) {
      btn.setAttribute('aria-pressed', a11yMap[key] ? 'true' : 'false');
    }
    const isSearching = searchQuery.trim().length > 0;
    if (quickWorldBoxEl) {
      quickWorldBoxEl.hidden =
        isSearching || (activeCategory !== 'all' && activeCategory !== 'world-visuals');
    }
    if (quickAudioBoxEl) {
      quickAudioBoxEl.hidden =
        isSearching || (activeCategory !== 'all' && activeCategory !== 'audio-captions');
    }
    if (quickComfortBoxEl) {
      quickComfortBoxEl.hidden =
        isSearching || (activeCategory !== 'all' && activeCategory !== 'hud-comfort');
    }
    if (reloadBannerEl && reloadLabelEl && reloadBtnEl) {
      reloadBannerEl.hidden = pendingReloadFlags.size === 0;
      reloadLabelEl.textContent = `${pendingReloadFlags.size} visual/world option${pendingReloadFlags.size === 1 ? '' : 's'} queued for next reload.`;
      reloadBtnEl.textContent = `Apply & Reload (${pendingReloadFlags.size})`;
    }
    if (statusEl) statusEl.textContent = statusText;
    if (triggerBtn) triggerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');

    if (listEl && doc) {
      const items: OptionToggleDefinition[] = filterOptionCatalog(searchQuery, activeCategory);
      const nodes: HTMLLIElement[] = [];
      if (items.length === 0) {
        const empty = doc.createElement('li');
        empty.className = 'aw-opt-empty';
        empty.setAttribute('role', 'status');
        const trimmed = searchQuery.trim();
        empty.textContent = trimmed
          ? `No options match "${trimmed}". Press Escape to clear filter.`
          : 'No options in this category.';
        nodes.push(empty);
      }
      for (const item of items) {
        const isOn = resolveEffectiveOptionEnabled(item.flag, prefs, urlRequested, activeFlagsSet, {
          lowStart,
          pendingReloadFlags,
        });
        const controlState = describeOptionControlState(
          item.flag,
          prefs,
          urlRequested,
          activeFlagsSet,
          { lowStart, pendingReloadFlags, catalogEntry: item, effectiveEnabled: isOn },
        );
        const guidance = getOptionVisualGuidance(item.flag);
        const li = doc.createElement('li');
        li.className = 'aw-opt-item';
        li.dataset.optionFlag = item.flag;

        const copy = doc.createElement('div');
        copy.className = 'aw-opt-item-copy';
        const nameEl = doc.createElement('span');
        nameEl.className = 'aw-opt-item-name';
        nameEl.textContent = item.shortcut
          ? `${item.label} (${formatShortcut(item.shortcut, { nav: win?.navigator })})`
          : item.label;
        const descEl = doc.createElement('span');
        descEl.className = 'aw-opt-item-desc';
        descEl.textContent = item.description;
        copy.appendChild(nameEl);
        copy.appendChild(descEl);
        const describedBy = appendOptionGuidanceMarkup(
          doc,
          copy,
          item.flag,
          controlState,
          guidance,
        );

        const actions = doc.createElement('div');
        actions.className = 'aw-opt-item-actions';

        const toggleBtn = doc.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'aw-opt-btn';
        toggleBtn.dataset.optionToggle = item.flag;
        toggleBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        toggleBtn.setAttribute('aria-label', `${item.label}: ${isOn ? 'On' : 'Off'}`);
        if (describedBy) toggleBtn.setAttribute('aria-describedby', describedBy);
        toggleBtn.textContent = isOn ? 'On' : 'Off';
        toggleBtn.addEventListener('click', () => {
          toggleOption(item.flag);
        });
        actions.appendChild(toggleBtn);

        if (controlState.canResetToAuto) {
          const autoBtn = doc.createElement('button');
          autoBtn.type = 'button';
          autoBtn.className = 'aw-opt-btn';
          autoBtn.dataset.optionAuto = item.flag;
          autoBtn.setAttribute('aria-label', `Return ${item.label} to automatic selection`);
          autoBtn.textContent = 'Use Auto';
          autoBtn.addEventListener('click', () => {
            resetOptionToAuto(item.flag);
          });
          actions.appendChild(autoBtn);
        }

        li.appendChild(copy);
        li.appendChild(actions);
        nodes.push(li);
      }
      listEl.replaceChildren(...nodes);
    }
  }

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const want = Boolean(next);
    if (open === want) return;
    open = want;
    if (dialogEl) {
      if (open) {
        syncUi();
        chromeCapsHandle?.onOpen();
        if (typeof dialogEl.showModal === 'function') {
          try {
            if (!dialogEl.open) dialogEl.showModal();
          } catch {
            dialogEl.setAttribute('open', '');
          }
        } else {
          dialogEl.setAttribute('open', '');
        }
        safeCall(() => searchInputEl?.focus?.());
      } else {
        if (dialogEl.open) {
          if (typeof dialogEl.close === 'function') dialogEl.close();
          else dialogEl.removeAttribute('open');
        }
        if (!isOptionsCleanViewActive(doc)) {
          safeCall(() => triggerBtn?.focus?.());
        }
      }
    }
    syncUi();
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);

    const dialogId = 'aw-options-drawer-dialog';
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-opt-trigger';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', dialogId);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', OPTIONS_DRAWER_HOTKEY_LABEL);
    trigger.setAttribute(
      'title',
      `Open Game Options (${formatShortcut(OPTIONS_DRAWER_HOTKEY_LABEL, { nav: win?.navigator })})`,
    );
    trigger.textContent = 'Options';
    const onTriggerClick = () => setOpen(!open);
    trigger.addEventListener('click', onTriggerClick);
    removers.push(() => trigger.removeEventListener('click', onTriggerClick));
    doc.body.appendChild(trigger);
    triggerBtn = trigger;
    removers.push(() => trigger.remove?.());
    removers.push(suppressSkeletonOptionsPills(doc, win));

    const dialog = doc.createElement('dialog') as HTMLDialogElement;
    dialog.id = dialogId;
    dialog.className = 'aw-opt-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Arcward Options');
    dialogEl = dialog;

    const head = doc.createElement('div');
    head.className = 'aw-opt-head';
    const heading = doc.createElement('h2');
    heading.className = 'aw-opt-title';
    heading.textContent = 'Options';
    const headActions = doc.createElement('div');
    headActions.className = 'aw-opt-head-actions';
    const fieldPackBtn = doc.createElement('button');
    fieldPackBtn.type = 'button';
    fieldPackBtn.className = 'aw-opt-btn';
    fieldPackBtn.dataset.role = 'field-pack-toggle';
    fieldPackBtn.setAttribute('aria-pressed', 'false');
    fieldPackBtn.textContent = 'Field Pack (All 10)';
    const onFieldPackClick = () => {
      toggleFieldPack();
    };
    fieldPackBtn.addEventListener('click', onFieldPackClick);
    removers.push(() => fieldPackBtn.removeEventListener('click', onFieldPackClick));
    fieldPackBtnRef = fieldPackBtn;
    const ringTravelPackBtn = doc.createElement('button');
    ringTravelPackBtn.type = 'button';
    ringTravelPackBtn.className = 'aw-opt-btn';
    ringTravelPackBtn.dataset.role = 'ring-travel-pack-toggle';
    ringTravelPackBtn.setAttribute('aria-pressed', 'false');
    const ringTravelPackLabel = doc.createElement('span');
    ringTravelPackLabel.textContent = `Ring Travel Pack (All ${RING_TRAVEL_PACK_FLAGS.length})`;
    const ringTravelPackBadge = doc.createElement('span');
    ringTravelPackBadge.className = 'aw-opt-badge';
    ringTravelPackBadge.dataset.role = 'ring-travel-pack-count';
    ringTravelPackBadge.textContent = `0/${RING_TRAVEL_PACK_FLAGS.length}`;
    ringTravelPackBtn.appendChild(ringTravelPackLabel);
    ringTravelPackBtn.appendChild(ringTravelPackBadge);
    const onRingTravelPackClick = () => {
      toggleRingTravelPack();
    };
    ringTravelPackBtn.addEventListener('click', onRingTravelPackClick);
    removers.push(() => ringTravelPackBtn.removeEventListener('click', onRingTravelPackClick));
    ringTravelPackBtnRef = ringTravelPackBtn;
    ringTravelPackBadgeEl = ringTravelPackBadge;
    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-opt-btn';
    resetBtn.dataset.role = 'reset-options';
    resetBtn.textContent = 'Reset to Core Defaults';
    const onResetClick = () => resetDefaults();
    resetBtn.addEventListener('click', onResetClick);
    removers.push(() => resetBtn.removeEventListener('click', onResetClick));
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-opt-close';
    closeBtn.setAttribute('aria-label', 'Close Options');
    closeBtn.textContent = 'Close';
    const onCloseBtnClick = () => setOpen(false);
    closeBtn.addEventListener('click', onCloseBtnClick);
    removers.push(() => closeBtn.removeEventListener('click', onCloseBtnClick));
    headActions.appendChild(fieldPackBtn);
    headActions.appendChild(ringTravelPackBtn);
    headActions.appendChild(resetBtn);
    headActions.appendChild(closeBtn);
    head.appendChild(heading);
    head.appendChild(headActions);
    dialog.appendChild(head);

    const toolbar = doc.createElement('div');
    toolbar.className = 'aw-opt-toolbar';
    const search = doc.createElement('input');
    search.type = 'search';
    search.className = 'aw-opt-search';
    search.placeholder = 'Filter options (sound, thermal, compass, Shift+E)...';
    search.setAttribute('aria-label', 'Filter options');
    const onSearchInput = () => {
      searchQuery = search.value;
      syncUi();
    };
    search.addEventListener('input', onSearchInput);
    removers.push(() => search.removeEventListener('input', onSearchInput));
    searchInputEl = search;
    toolbar.appendChild(search);

    const tabs = doc.createElement('div');
    tabs.className = 'aw-opt-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Option categories');
    const allTabs: ReadonlyArray<{ id: OptionCategoryId | 'all'; label: string }> = [
      { id: 'all', label: 'All' },
      ...OPTION_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
    ];
    for (const tabMeta of allTabs) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-opt-tab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', tabMeta.id === activeCategory ? 'true' : 'false');
      btn.dataset.category = tabMeta.id;
      const lbl = doc.createElement('span');
      lbl.className = 'aw-opt-tab-label';
      lbl.textContent = tabMeta.label;
      const badge = doc.createElement('span');
      badge.className = 'aw-opt-badge';
      badge.dataset.categoryCount = tabMeta.id;
      badge.textContent = '0';
      btn.appendChild(lbl);
      btn.appendChild(badge);
      const onTabClick = () => {
        activeCategory = tabMeta.id;
        syncUi();
      };
      btn.addEventListener('click', onTabClick);
      removers.push(() => btn.removeEventListener('click', onTabClick));
      tabButtons.set(tabMeta.id, btn);
      tabBadgeEls.set(tabMeta.id, badge);
      tabs.appendChild(btn);
    }
    toolbar.appendChild(tabs);
    dialog.appendChild(toolbar);

    const banner = doc.createElement('div');
    banner.className = 'aw-opt-banner';
    banner.hidden = true;
    const bannerLabel = doc.createElement('span');
    const bannerBtn = doc.createElement('button');
    bannerBtn.type = 'button';
    bannerBtn.className = 'aw-opt-btn';
    bannerBtn.dataset.role = 'apply-reload';
    bannerBtn.textContent = 'Apply & Reload';
    const onReloadClick = () => applyReload();
    bannerBtn.addEventListener('click', onReloadClick);
    removers.push(() => bannerBtn.removeEventListener('click', onReloadClick));
    banner.appendChild(bannerLabel);
    banner.appendChild(bannerBtn);
    reloadBannerEl = banner;
    reloadLabelEl = bannerLabel;
    reloadBtnEl = bannerBtn;
    dialog.appendChild(banner);

    const quickWorld = doc.createElement('section');
    quickWorld.className = 'aw-opt-section';
    const worldHeading = doc.createElement('h3');
    worldHeading.className = 'aw-opt-section-title';
    worldHeading.textContent = 'Habitat & Visual Quality';
    const habRow = doc.createElement('div');
    habRow.className = 'aw-opt-quick-row';
    const habitatDefs: ReadonlyArray<{ id: HabitatPresetId; label: string }> = [
      { id: 'open', label: 'Open Ring' },
      { id: 'closed-habitat', label: 'Closed Habitat' },
      { id: 'banded-habitat', label: '3-Land / 3-Window Habitat' },
    ];
    for (const hDef of habitatDefs) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-opt-btn';
      btn.dataset.habitat = hDef.id;
      btn.setAttribute('aria-pressed', hDef.id === currentHabitat ? 'true' : 'false');
      btn.textContent = hDef.label;
      const onClick = () => void selectHabitat(hDef.id);
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      habitatButtons.set(hDef.id, btn);
      habRow.appendChild(btn);
    }
    const qualRow = doc.createElement('div');
    qualRow.className = 'aw-opt-quick-row';
    for (const q of ['high', 'low'] as readonly Quality[]) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-opt-btn';
      btn.dataset.quality = q;
      btn.setAttribute('aria-pressed', (lowStart ? q === 'low' : q === 'high') ? 'true' : 'false');
      btn.textContent = q === 'high' ? 'Quality: High' : 'Quality: Low';
      const onQual = () => {
        if (!win?.location) return;
        const u = new URL(win.location.href || 'https://arcward.app/');
        u.searchParams.set('q', q);
        const rel = `${u.pathname}${u.search}${u.hash}`;
        if (typeof safeOpts.navigate === 'function') safeOpts.navigate(rel);
        else navigateRingUrl(rel, { app, win });
      };
      btn.addEventListener('click', onQual);
      removers.push(() => btn.removeEventListener('click', onQual));
      qualRow.appendChild(btn);
    }
    const qualNote = doc.createElement('p');
    qualNote.className = 'aw-opt-quality-note';
    qualNote.textContent =
      'Quality: Low draws grass to 30 m (vs 90 m), trees to 1.5 km (vs 3 km), 2x1024 shadows (vs 4x2048), lighter water & clouds, and pauses Living Ring extras to stay within laptop budgets.';
    quickWorld.appendChild(worldHeading);
    quickWorld.appendChild(habRow);
    quickWorld.appendChild(qualRow);
    quickWorld.appendChild(qualNote);
    resetDensity = renderLifeDensityControl(
      doc,
      quickWorld,
      prefs,
      removers,
      (mode, save) => {
        prefs = { ...prefs, lifeDensity: mode };
        if (save) saveOptionsPreferences(prefs, storage);
      },
      false,
      { lowStart, search: initialSearch },
    );
    renderLivingRingGuideSection(doc, quickWorld);
    quickWorldBoxEl = quickWorld;
    dialog.appendChild(quickWorld);

    const quickAudio = doc.createElement('section');
    quickAudio.className = 'aw-opt-section';
    const audioHeading = doc.createElement('h3');
    audioHeading.className = 'aw-opt-section-title';
    audioHeading.textContent = 'Audio & Captions Mix';
    const audioBtnRow = doc.createElement('div');
    audioBtnRow.className = 'aw-opt-quick-row';
    const createSlider = (
      key: string,
      label: string,
      min: number,
      max: number,
      step: number,
      initialPct: number,
      onPct: (pct: number) => void,
    ): { wrap: HTMLElement; input: HTMLInputElement; valEl: HTMLElement } => {
      const wrap = doc.createElement('label');
      wrap.className = 'aw-opt-slider-item';
      const top = doc.createElement('div');
      top.className = 'aw-opt-head';
      const lbl = doc.createElement('span');
      lbl.textContent = label;
      const valEl = doc.createElement('span');
      valEl.textContent = `${initialPct}%`;
      top.appendChild(lbl);
      top.appendChild(valEl);
      const input = doc.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(initialPct);
      input.dataset.a11ySlider = key;
      const onInput = () => {
        const n = Number(input.value);
        if (!Number.isFinite(n)) return;
        onPct(n);
      };
      input.addEventListener('input', onInput);
      removers.push(() => input.removeEventListener('input', onInput));
      wrap.appendChild(top);
      wrap.appendChild(input);
      return { wrap, input, valEl };
    };

    const muteBtn = doc.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'aw-opt-btn';
    muteBtn.dataset.role = 'mute-audio';
    const onMuteClick = () => toggleMute();
    muteBtn.addEventListener('click', onMuteClick);
    removers.push(() => muteBtn.removeEventListener('click', onMuteClick));
    muteBtnRef = muteBtn;
    const monoBtn = doc.createElement('button');
    monoBtn.type = 'button';
    monoBtn.className = 'aw-opt-btn';
    monoBtn.dataset.a11yToggle = 'monoAudio';
    monoBtn.textContent = 'Mono Audio';
    const onMonoClick = () => {
      commitA11yPatch({ monoAudio: !a11yPrefs.monoAudio });
      syncUi();
    };
    monoBtn.addEventListener('click', onMonoClick);
    removers.push(() => monoBtn.removeEventListener('click', onMonoClick));
    a11yToggleButtons.set('monoAudio', monoBtn);
    audioBtnRow.appendChild(muteBtn);
    audioBtnRow.appendChild(monoBtn);

    const audioSliders = doc.createElement('div');
    audioSliders.className = 'aw-opt-slider-grid';
    const ambS = createSlider(
      'ambienceGain',
      'Ambience Volume',
      0,
      100,
      5,
      Math.round(a11yPrefs.ambienceGain * 100),
      (pct) => {
        if (prefs.audioMuted && pct > 0) prefs = { ...prefs, audioMuted: false };
        saveOptionsPreferences(prefs, storage);
        commitA11yPatch({ ambienceGain: pct / 100 });
        syncUi();
      },
    );
    ambienceSliderEl = ambS.input;
    ambienceValueEl = ambS.valEl;
    const effS = createSlider(
      'effectsGain',
      'Effects Volume',
      0,
      100,
      5,
      Math.round(a11yPrefs.effectsGain * 100),
      (pct) => {
        if (prefs.audioMuted && pct > 0) prefs = { ...prefs, audioMuted: false };
        saveOptionsPreferences(prefs, storage);
        commitA11yPatch({ effectsGain: pct / 100 });
        syncUi();
      },
    );
    effectsSliderEl = effS.input;
    effectsValueEl = effS.valEl;
    const uiS = createSlider(
      'uiGain',
      'UI Cue Volume',
      0,
      100,
      5,
      Math.round(a11yPrefs.uiGain * 100),
      (pct) => {
        commitA11yPatch({ uiGain: pct / 100 });
        syncUi();
      },
    );
    uiVolSliderEl = uiS.input;
    uiVolValueEl = uiS.valEl;
    const capS = createSlider(
      'captionScale',
      'Captions Scale',
      85,
      160,
      5,
      Math.round(a11yPrefs.captionScale * 100),
      (pct) => {
        commitA11yPatch({ captionScale: pct / 100 });
        syncUi();
      },
    );
    captionScaleSliderEl = capS.input;
    captionScaleValueEl = capS.valEl;
    audioSliders.appendChild(ambS.wrap);
    audioSliders.appendChild(effS.wrap);
    audioSliders.appendChild(uiS.wrap);
    audioSliders.appendChild(capS.wrap);

    quickAudio.appendChild(audioHeading);
    quickAudio.appendChild(audioBtnRow);
    quickAudio.appendChild(audioSliders);
    quickAudioBoxEl = quickAudio;
    dialog.appendChild(quickAudio);

    // Quick HUD & Comfort toggles synced live with `arcward.a11y.v1`.
    const quickComfort = doc.createElement('section');
    quickComfort.className = 'aw-opt-section';
    const comfortHeading = doc.createElement('h3');
    comfortHeading.className = 'aw-opt-section-title';
    comfortHeading.textContent = 'Comfort & Accessibility';
    const comfortRow = doc.createElement('div');
    comfortRow.className = 'aw-opt-quick-row';
    const comfortDefs: ReadonlyArray<{
      key: 'highContrast' | 'reducedMotion' | 'softenFlashes' | 'holdToToggleInput';
      label: string;
    }> = [
      { key: 'highContrast', label: 'High Contrast' },
      { key: 'reducedMotion', label: 'Reduced Motion' },
      { key: 'softenFlashes', label: 'Soften Flashes' },
      { key: 'holdToToggleInput', label: 'Hold-to-Toggle Keys' },
    ];
    for (const cDef of comfortDefs) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-opt-btn';
      btn.dataset.a11yToggle = cDef.key;
      btn.textContent = cDef.label;
      const onClick = () => {
        commitA11yPatch({ [cDef.key]: !a11yPrefs[cDef.key] });
        syncUi();
      };
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      a11yToggleButtons.set(cDef.key, btn);
      comfortRow.appendChild(btn);
    }
    const comfortSliders = doc.createElement('div');
    comfortSliders.className = 'aw-opt-slider-grid';
    const scaleS = createSlider(
      'uiScale',
      'HUD Scale',
      75,
      200,
      5,
      Math.round(a11yPrefs.uiScale * 100),
      (pct) => {
        commitA11yPatch({ uiScale: pct / 100 });
        syncUi();
      },
    );
    uiScaleSliderEl = scaleS.input;
    uiScaleValueEl = scaleS.valEl;
    comfortSliders.appendChild(scaleS.wrap);

    const fovWrap = doc.createElement('div');
    fovWrap.className = 'aw-opt-slider-item';
    const fovTop = doc.createElement('div');
    fovTop.className = 'aw-opt-head';
    const fovLbl = doc.createElement('label');
    fovLbl.setAttribute('for', 'aw-opt-fov-input');
    fovLbl.textContent = 'Field of View';
    const fovRight = doc.createElement('span');
    fovRight.className = 'aw-opt-slider-head-right';
    const fovVal = doc.createElement('span');
    fovVal.dataset.role = 'fov-value';
    fovVal.textContent = `${prefs.fovDeg}°`;
    const fovResetBtn = doc.createElement('button');
    fovResetBtn.type = 'button';
    fovResetBtn.className = 'aw-opt-btn aw-opt-fov-reset';
    fovResetBtn.dataset.role = 'reset-fov';
    fovResetBtn.setAttribute('aria-label', `Reset Field of View to ${DEFAULT_CAMERA_FOV_DEG}°`);
    fovResetBtn.textContent = 'Reset';
    fovResetBtn.disabled = prefs.fovDeg === DEFAULT_CAMERA_FOV_DEG;
    const onFovReset = () => setFovDeg(DEFAULT_CAMERA_FOV_DEG);
    fovResetBtn.addEventListener('click', onFovReset);
    removers.push(() => fovResetBtn.removeEventListener('click', onFovReset));
    fovRight.appendChild(fovVal);
    fovRight.appendChild(fovResetBtn);
    fovTop.appendChild(fovLbl);
    fovTop.appendChild(fovRight);
    const fovInput = doc.createElement('input');
    fovInput.id = 'aw-opt-fov-input';
    fovInput.type = 'range';
    fovInput.min = String(MIN_CAMERA_FOV_DEG);
    fovInput.max = String(MAX_CAMERA_FOV_DEG);
    fovInput.step = '1';
    fovInput.value = String(prefs.fovDeg);
    fovInput.dataset.optSlider = 'fovDeg';
    fovInput.setAttribute('aria-label', 'Field of View');
    const onFovInput = () => {
      const n = Number(fovInput.value);
      if (!Number.isFinite(n)) return;
      setFovDeg(n);
    };
    fovInput.addEventListener('input', onFovInput);
    removers.push(() => fovInput.removeEventListener('input', onFovInput));
    fovWrap.appendChild(fovTop);
    fovWrap.appendChild(fovInput);
    fovSliderEl = fovInput;
    fovValueEl = fovVal;
    fovResetBtnEl = fovResetBtn;
    comfortSliders.appendChild(fovWrap);

    quickComfort.appendChild(comfortHeading);
    quickComfort.appendChild(comfortRow);
    quickComfort.appendChild(comfortSliders);
    quickComfortBoxEl = quickComfort;
    dialog.appendChild(quickComfort);

    chromeCapsHandle = attachOptionsChromeCaps({
      app,
      doc,
      win: win as Parameters<typeof attachOptionsChromeCaps>[0]['win'],
      pipHost: comfortRow,
      audioHost: quickAudio,
      onStatus(msg) {
        statusText = msg;
        if (statusEl && !stopped) statusEl.textContent = msg;
      },
    });
    removers.push(() => {
      chromeCapsHandle?.dispose();
      chromeCapsHandle = null;
    });

    const listWrap = doc.createElement('section');
    listWrap.className = 'aw-opt-section';
    const listHeading = doc.createElement('h3');
    listHeading.className = 'aw-opt-section-title';
    listHeading.textContent = 'Features & Modes';
    const ul = doc.createElement('ul');
    ul.className = 'aw-opt-list';
    listEl = ul;
    listWrap.appendChild(listHeading);
    listWrap.appendChild(ul);
    dialog.appendChild(listWrap);

    const status = doc.createElement('div');
    status.className = 'aw-opt-status';
    status.setAttribute('aria-live', 'polite');
    status.textContent = statusText;
    statusEl = status;
    dialog.appendChild(status);

    const onCancel = (ev: Event) => {
      ev.preventDefault();
      if (searchQuery.length > 0) {
        searchQuery = '';
        if (searchInputEl) searchInputEl.value = '';
        syncUi();
        safeCall(() => searchInputEl?.focus?.());
        return;
      }
      setOpen(false);
    };
    const onDialogClose = () => {
      if (stopped || !open) return;
      open = false;
      if (!isOptionsCleanViewActive(doc)) {
        safeCall(() => triggerBtn?.focus?.());
      }
      syncUi();
    };
    const onDialogClick = (ev: MouseEvent) => {
      if (ev.target !== dialog || typeof dialog.getBoundingClientRect !== 'function') return;
      const rect = dialog.getBoundingClientRect();
      const clickedOutside =
        ev.clientX < rect.left ||
        ev.clientX > rect.right ||
        ev.clientY < rect.top ||
        ev.clientY > rect.bottom;
      if (clickedOutside) setOpen(false);
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onDialogClose);
    dialog.addEventListener('click', onDialogClick as EventListener);
    removers.push(() => dialog.removeEventListener('cancel', onCancel));
    removers.push(() => dialog.removeEventListener('close', onDialogClose));
    removers.push(() => dialog.removeEventListener('click', onDialogClick as EventListener));
    doc.body.appendChild(dialog);
    removers.push(() => dialog.remove?.());

    const onKeyDown = (ev: KeyboardEvent) => {
      if (stopped) return;
      if (open && shouldHandleOptionsDrawerEscape(ev, doc, dialog)) {
        if (searchQuery.length > 0) {
          ev.preventDefault();
          ev.stopPropagation?.();
          searchQuery = '';
          if (searchInputEl) searchInputEl.value = '';
          syncUi();
          safeCall(() => searchInputEl?.focus?.());
          return;
        }
        ev.preventDefault();
        setOpen(false);
        return;
      }
      if (shouldToggleOptionsDrawerKey(ev, doc, dialog)) {
        ev.preventDefault();
        setOpen(!open);
      }
    };
    win?.addEventListener('keydown', onKeyDown as EventListener, true);
    removers.push(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));

    const onHabitatSelect = (ev: Event) => {
      if (stopped) return;
      const custom = ev as CustomEvent<HabitatSelectDetail>;
      const presetId = custom?.detail?.presetId;
      if (presetId !== 'open' && presetId !== 'closed-habitat' && presetId !== 'banded-habitat') {
        return;
      }
      ev.preventDefault?.();
      void selectHabitat(presetId);
    };
    doc.addEventListener(HABITAT_SELECT_EVENT, onHabitatSelect as EventListener);
    removers.push(() =>
      doc.removeEventListener(HABITAT_SELECT_EVENT, onHabitatSelect as EventListener),
    );

    // FPS counter hidden from another control (⚙ Options chip, Alt+Shift+O): clear the
    // Drawer's saved "FPS & Perf HUD" override too, so it does not come back next boot (#4741).
    const onPerfHudChange = (ev: Event) => {
      if (stopped) return;
      const detail = (ev as CustomEvent<Partial<PerfHudChangeDetail> | null>)?.detail;
      if (detail?.active !== false || detail.source === 'flag') return;
      if (
        resolveEffectiveOptionEnabled(PERF_PROFILER_FLAG, prefs, urlRequested, activeFlagsSet) ||
        prefs.flagOverrides[PERF_PROFILER_FLAG] === true
      ) {
        toggleOption(PERF_PROFILER_FLAG, false);
      }
    };
    doc.addEventListener(PERF_HUD_CHANGE_EVENT, onPerfHudChange);
    removers.push(() => doc.removeEventListener(PERF_HUD_CHANGE_EVENT, onPerfHudChange));

    syncUi();
  }

  const offRing = app?.onRingChange?.((u) => {
    if (stopped) return;
    currentHabitat = readHabitatFromSpec(u?.spec);
    if (u?.spec && u.spec.ends !== 'caps') {
      baseOpenSpec = u.spec;
    }
    syncUi();
  });

  return {
    get open() {
      return open && !stopped;
    },
    get habitat() {
      return currentHabitat;
    },
    get pendingReloadCount() {
      return pendingReloadFlags.size;
    },
    setOpen,
    toggleOption,
    resetOptionToAuto,
    toggleFieldPack,
    toggleRingTravelPack,
    selectHabitat,
    setFovDeg,
    resetDefaults,
    applyReload,
    readPreferences: () => prefs,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      safeCall(offRing);
      for (const flagName of [...liveStops.keys()]) {
        stopLiveFlag(flagName);
      }
      for (const fn of removers.splice(0).reverse()) {
        safeCall(fn);
      }
      safeCall(releaseStyle);
      releaseStyle = null;
      triggerBtn = null;
      dialogEl = null;
      fovSliderEl = null;
      fovValueEl = null;
      fovResetBtnEl = null;
      fieldPackBtnRef = null;
      ringTravelPackBtnRef = null;
      ringTravelPackBadgeEl = null;
      tabBadgeEls.clear();
    },
  };
}
