// Shared constants, style injection, hotkey/modal/clean-view guards, and DOM/storage helpers (`#6955`).
import type { RingSpec } from '@arcward/core';
import {
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  DEFAULT_A11Y_PREFERENCES,
  normalizeA11yPreferences,
} from '@arcward/ui';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
} from '../../keyboard-guards.ts';
import { OPTIONS_DRAWER_CSS } from '../styles.ts';
import type { HabitatPresetId, OptionsDomRefs } from './types.ts';

export const OPTIONS_DRAWER_STYLE_ID = 'aw-options-drawer-style';
export const OPTIONS_DRAWER_HOTKEY_LABEL = 'Alt+Shift+,';
export const HABITAT_SELECT_EVENT = 'arcward:select-habitat';
export const HABITAT_CHANGED_EVENT = 'arcward:habitat-changed';

const styleRefCounts = new WeakMap<Document, number>();

/** Injects `OPTIONS_DRAWER_CSS` once per Document and returns a reference-counted release callback. */
export function acquireStyle(doc: Document): () => void {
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
export function suppressSkeletonOptionsPills(
  doc: Document,
  win: Window | null | undefined,
): () => void {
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

/** Runs an external callback while isolating DOM/teardown exceptions. */
export function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate external handler errors.
  }
}

/** Dispatches a DOM CustomEvent safely on real or stub documents. */
export function dispatchDocEvent(doc: Document | undefined, type: string, detail: unknown): void {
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

/** Returns true when Clean View (`aw-clean`) is currently active on `doc`. */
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

/** Derives the active habitat preset from a `RingSpec`'s ends/bands fields. */
export function readHabitatFromSpec(
  spec: Pick<RingSpec, 'ends' | 'bands'> | undefined,
): HabitatPresetId {
  if (spec?.ends !== 'caps') return 'open';
  return (spec.bands ?? 1) >= 2 ? 'banded-habitat' : 'closed-habitat';
}

/** Reads persisted a11y preferences safely, returning defaults when storage is absent/invalid. */
export function readA11yPrefs(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): A11yPreferences {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_A11Y_PREFERENCES;
  try {
    const raw = storage.getItem(A11Y_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_A11Y_PREFERENCES;
    return normalizeA11yPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_A11Y_PREFERENCES;
  }
}

/** Persists normalized a11y preferences to `storage`, ignoring quota/private-mode throws. */
export function writeA11yPrefs(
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

/** Lazily constructs a closed or banded O'Neill habitat spec from an open RingSpec. */
export async function defaultApplyHabitatSpec(
  base: RingSpec,
  presetId: 'closed-habitat' | 'banded-habitat',
): Promise<RingSpec> {
  const { buildOneillCylinderRingSpec } = await import('../oneill-spec.ts');
  return buildOneillCylinderRingSpec(
    base,
    presetId === 'banded-habitat' ? 'banded-cylinder' : 'closed-cylinder',
  );
}

/** Returns an initialized empty `OptionsDomRefs` structure. */
export function emptyOptionsDomRefs(): OptionsDomRefs {
  return {
    triggerBtn: null,
    dialogEl: null,
    searchInputEl: null,
    fieldPackBtnRef: null,
    ringTravelPackBtnRef: null,
    ringTravelPackBadgeEl: null,
    listEl: null,
    reloadBannerEl: null,
    reloadBtnEl: null,
    reloadLabelEl: null,
    statusEl: null,
    tabButtons: new Map(),
    tabBadgeEls: new Map(),
    habitatButtons: new Map(),
    a11yToggleButtons: new Map(),
    muteBtnRef: null,
    uiScaleSliderEl: null,
    uiScaleValueEl: null,
    fovSliderEl: null,
    fovValueEl: null,
    fovResetBtnEl: null,
    captionScaleSliderEl: null,
    captionScaleValueEl: null,
    ambienceSliderEl: null,
    ambienceValueEl: null,
    effectsSliderEl: null,
    effectsValueEl: null,
    uiVolSliderEl: null,
    uiVolValueEl: null,
    quickWorldBoxEl: null,
    quickAudioBoxEl: null,
    quickComfortBoxEl: null,
    chromeCapsHandle: null,
  };
}

/** Builds a labeled percentage slider control and registers listener teardown in `removers`. */
export function createOptionsSlider(
  doc: Document,
  removers: Array<() => void>,
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  initialPct: number,
  onPct: (pct: number) => void,
): { wrap: HTMLElement; input: HTMLInputElement; valEl: HTMLElement } {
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
}
