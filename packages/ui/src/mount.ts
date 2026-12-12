// The overlay: four corner areas of panels over the canvas, one DOM update pass at most
// every 250 ms, a toast line, backquote for the HUD, and H for clean view.
import { type ObsRecord, UI_UPDATE_METRIC } from '@arcward/core';
import { obs } from '@arcward/obs';
import { RELEASE_GAME_INPUT_EVENT } from './dom.ts';
import { formatModifierKey } from './key-labels.ts';
import {
  CONDITIONAL_PANEL_SPECS,
  type ConditionalPanelSpec,
  DORMANT_PANEL_SPECS,
  type DormantPanelSpec,
  EAGER_PANELS,
  installConditionalStub,
  installDormantStub,
  type LazySlotHandlers,
} from './lazy.ts';
import { craftTierLabel, defaultCraftTelemetry, nextCraftTier } from './panels/craft/format.ts';
import { orderedTourPresets } from './panels/ring-picker/tour.ts';
import {
  formatScrimAlpha,
  parseDatasetLuminance,
  SCENE_LUMINANCE_DATASET_KEY,
  SCENE_LUMINANCE_EVENT,
} from './scrim.ts';
import { UI_CSS } from './style.ts';
import type {
  Panel,
  PanelArea,
  PanelContext,
  PanelInstance,
  UiApi,
  UiHandle,
  UiState,
} from './types.ts';

export { discoverPanels } from './discover.ts';

/** The DOM is updated at most this often (task: at most 4 times a second). */
export const UI_UPDATE_MS = 250;
/** Maximum display length for sanitized toast notifications. */
export const MAX_TOAST_TEXT_LEN = 240;
const TOAST_MS = 2500;
const LOCK_HINT_MS = 3500;
/** The first few times the pointer locks, the hint stays longer (#4831). */
export const LOCK_HINT_FIRST_MS = 8000;
export const LOCK_HINT_FIRST_COUNT = 3;
export const LOCK_HINT_SEEN_KEY = 'aw-lock-hint-seen';
export const LOCK_ESC_TIP_KEY = 'aw-lock-esc-tip';
export const LOCK_ESC_TIP = 'Tip: press Tab to show the cursor without leaving the game.';
/** A key pressed this recently explains an unlock (Tab, a panel hotkey); otherwise it was Esc. */
const LOCK_KEY_EXPLAINS_MS = 400;
const PANEL_HOTKEYS: Readonly<Record<string, string>> = {
  KeyM: 'ring-picker',
  KeyR: 'ring-picker',
  KeyT: 'time',
  KeyK: 'share',
};
const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
/** Passed to `render` when everything should be drawn. */
const ALL: ReadonlySet<keyof UiState> = new Set();
const AREAS: readonly PanelArea[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

function sanitizeToastText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < value.length && out.length < MAX_TOAST_TEXT_LEN; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += value.charAt(i);
    prevSpace = false;
  }
  return out.trim();
}

function isImeComposing(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

function readWindowSearch(doc: Document): string {
  try {
    return doc.defaultView?.location?.search ?? '';
  } catch {
    return '';
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t || typeof t !== 'object') return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
  }
  try {
    if (
      typeof t.closest === 'function' &&
      t.closest('[contenteditable=""], [contenteditable="true"]') != null
    ) {
      return true;
    }
    if (typeof t.getAttribute === 'function') {
      const role = t.getAttribute('role')?.trim().toLowerCase();
      if (role && EDITABLE_ARIA_ROLES.has(role)) return true;
    }
  } catch {
    // ignore foreign/disconnected node attribute errors
  }
  return false;
}

function presetHotkeyIndex(e: KeyboardEvent): number {
  if (e.shiftKey) return -1;
  const match = /^Digit([1-9])$/.exec(e.code);
  if (match) return Number(match[1]) - 1;
  if (!e.code && /^[1-9]$/.test(e.key)) return Number(e.key) - 1;
  return -1;
}

function searchHasFlag(search: string, name: string): boolean {
  if (!search) return false;
  for (const raw of new URLSearchParams(search).getAll('flags')) {
    for (const token of raw.split(',')) {
      if (token.trim() === name) return true;
    }
  }
  return false;
}

function isVisibleControl(el: HTMLElement): boolean {
  if (el.hidden || el.closest('[hidden]')) return false;
  return !(el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement).disabled;
}

function firstFocusable(container: ParentNode, selector: string): HTMLElement | null {
  for (const el of container.querySelectorAll<HTMLElement>(selector)) {
    if (isVisibleControl(el)) return el;
  }
  return null;
}

interface Mounted {
  panel: Panel;
  el: HTMLElement;
  inst: PanelInstance;
  dirty: boolean;
}

export interface MountOptions {
  /** Panels to mount instead of the folder scan (tests). */
  panels?: Panel[];
}

/** Mounts the overlay into `root` (normally a full-window element over the canvas). */
export function mountUi(root: HTMLElement, api: UiApi, options?: MountOptions | null): UiHandle {
  const safeOptions = options ?? {};
  const doc = root.ownerDocument;
  const updateHist = obs.hist(UI_UPDATE_METRIC);
  const initialDatasetLuminance = parseDatasetLuminance(
    doc.documentElement?.dataset?.[SCENE_LUMINANCE_DATASET_KEY],
  );
  const state: UiState = {
    ...api.initial,
    ...(api.initial.sceneLuminance === undefined && initialDatasetLuminance !== undefined
      ? { sceneLuminance: initialDatasetLuminance }
      : {}),
  };
  const changed = new Set<keyof UiState>();

  const host = doc.createElement('div');
  host.className = 'aw-ui';
  const style = doc.createElement('style');
  style.textContent = UI_CSS;
  host.append(style);
  const areas = new Map<PanelArea, HTMLElement>();
  for (const a of AREAS) {
    const el = doc.createElement('div');
    el.className = `aw-area aw-${a}`;
    areas.set(a, el);
    host.append(el);
  }
  // Publish corner/top-left area outer heights (#4827, #4980) on `host` only when
  // changed so sibling areas cap cleanly without layout-feedback ResizeObserver loops.
  const areaObservers: ResizeObserver[] = [];
  function observeAreaHeight(
    area: 'bottom-right' | 'top-left',
    cssVar: string,
    gapPx: number,
  ): void {
    const el = areas.get(area);
    if (!el || typeof ResizeObserver === 'undefined') return;
    let last = -1;
    const observer = new ResizeObserver(() => {
      const h = Math.ceil(el.offsetHeight);
      if (h === last) return;
      last = h;
      host.style.setProperty(cssVar, h > 0 ? `${h + gapPx}px` : '0px');
    });
    observer.observe(el);
    areaObservers.push(observer);
  }
  observeAreaHeight('bottom-right', '--aw-br-h', 8);
  observeAreaHeight('top-left', '--aw-tl-h', 14);
  const restoreBtn = doc.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.className = 'aw-restore';
  restoreBtn.setAttribute('aria-keyshortcuts', 'h');
  restoreBtn.title = 'Show overlay (H)';
  restoreBtn.hidden = true;
  const restoreLabel = doc.createElement('span');
  restoreLabel.textContent = 'Show UI';
  const restoreKey = doc.createElement('kbd');
  restoreKey.setAttribute('aria-hidden', 'true');
  restoreKey.textContent = 'H';
  restoreBtn.append(restoreLabel, restoreKey);
  host.append(restoreBtn);

  const suppressLockHint =
    api.showLockHint === false ||
    new URLSearchParams(readWindowSearch(doc)).get('benchShot') === '1';
  const lockHintEl = doc.createElement('div');
  lockHintEl.className = 'aw-lock-hint';
  lockHintEl.setAttribute('aria-hidden', 'true');
  // One action, large, with a key cap; the gentler alternative small beneath. Chrome's own
  // banner already says what Esc does, so it is not repeated here (#4831).
  const lockHintKey = doc.createElement('kbd');
  lockHintKey.textContent = 'Tab';
  const lockHintMain = doc.createElement('span');
  lockHintMain.className = 'aw-lock-hint-main';
  lockHintMain.append(lockHintKey, doc.createTextNode(' Show cursor'));
  const lockHintSub = doc.createElement('span');
  lockHintSub.className = 'aw-lock-hint-sub';
  lockHintSub.textContent = `Hold ${formatModifierKey('Alt', { nav: doc.defaultView?.navigator })} to peek`;
  lockHintEl.append(lockHintMain, lockHintSub);
  if (suppressLockHint) lockHintEl.hidden = true;
  host.append(lockHintEl);

  const toastEl = doc.createElement('div');
  toastEl.className = 'aw-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  host.append(toastEl);
  root.append(host);

  let destroyed = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const toast = (text: string) => {
    if (destroyed) return;
    const clean = sanitizeToastText(text);
    if (!clean) return;
    toastEl.textContent = clean;
    toastEl.classList.add('aw-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = undefined;
      if (!destroyed) toastEl.classList.remove('aw-show');
    }, TOAST_MS);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Number.NEGATIVE_INFINITY;
  const schedule = () => {
    if (destroyed || timer !== undefined) return;
    const now = performance.now();
    if (Number.isFinite(last) && now < last) last = now;
    const wait = Math.min(UI_UPDATE_MS, Math.max(0, last + UI_UPDATE_MS - now));
    timer = setTimeout(flush, wait);
  };

  const pendingConditionals = new Set<() => boolean>();
  const probeConditionals = () => {
    for (const check of pendingConditionals) {
      if (!check()) pendingConditionals.delete(check);
    }
  };

  const update = (change: Partial<UiState>) => {
    if (destroyed || !change || typeof change !== 'object' || Array.isArray(change)) return;
    for (const k of Object.keys(change) as (keyof UiState)[]) {
      if (
        k === ('__proto__' as keyof UiState) ||
        k === ('constructor' as keyof UiState) ||
        k === ('prototype' as keyof UiState)
      ) {
        continue;
      }
      if (state[k] === change[k]) continue;
      (state as unknown as Record<string, unknown>)[k] = change[k];
      changed.add(k);
    }
    if (changed.size > 0) {
      probeConditionals();
      schedule();
    }
  };

  const releaseGameInput = () => {
    host.dispatchEvent(new Event(RELEASE_GAME_INPUT_EVENT));
    try {
      api.releaseGameInput?.();
    } catch (err) {
      obs.error(err, { where: 'ui.releaseGameInput' });
    }
  };
  // Proxy instead of spreading `api` so callers (such as workbench/main.ts) that mutate
  // callbacks on `api` after mountUi() remain live for mounted panels.
  const panelApi: UiApi = new Proxy(api, {
    get(target, prop) {
      return prop === 'releaseGameInput' ? releaseGameInput : Reflect.get(target, prop, target);
    },
    has(target, prop) {
      return prop === 'releaseGameInput' || Reflect.has(target, prop);
    },
  });

  type MountEntry =
    | { readonly kind: 'eager'; readonly panel: Panel }
    | {
        readonly kind: 'dormant';
        readonly spec: DormantPanelSpec;
        readonly id: string;
        readonly area: PanelArea;
        readonly order: number;
        readonly devOnly?: boolean;
        readonly toggled?: boolean;
      }
    | {
        readonly kind: 'conditional';
        readonly spec: ConditionalPanelSpec;
        readonly id: string;
        readonly area: PanelArea;
        readonly order: number;
        readonly devOnly?: boolean;
      };

  const entries: MountEntry[] = safeOptions.panels
    ? safeOptions.panels
        .filter((p) => api.dev || !p.devOnly)
        .map((panel) => ({ kind: 'eager' as const, panel }))
    : [
        ...EAGER_PANELS.filter((p) => api.dev || !p.devOnly).map((panel) => ({
          kind: 'eager' as const,
          panel,
        })),
        ...DORMANT_PANEL_SPECS.map((spec) => ({
          kind: 'dormant' as const,
          spec,
          id: spec.id,
          area: spec.area,
          order: spec.order,
        })),
        ...CONDITIONAL_PANEL_SPECS.filter((spec) => api.dev || !spec.devOnly).map((spec) => ({
          kind: 'conditional' as const,
          spec,
          id: spec.id,
          area: spec.area,
          order: spec.order,
          devOnly: spec.devOnly,
        })),
      ].sort((a, b) => {
        const orderA = a.kind === 'eager' ? a.panel.order : a.order;
        const orderB = b.kind === 'eager' ? b.panel.order : b.order;
        const idA = a.kind === 'eager' ? a.panel.id : a.id;
        const idB = b.kind === 'eager' ? b.panel.id : b.id;
        return orderA - orderB || idA.localeCompare(idB);
      });

  const mounted: Mounted[] = [];
  const createLazyHandlers = (m: Mounted, el: HTMLElement, id: string): LazySlotHandlers => ({
    isDestroyed: () => destroyed,
    onMounted(panel, inst) {
      m.panel = panel;
      m.inst = inst;
      m.dirty = true;
      schedule();
    },
    onLoadError(err) {
      el.remove();
      const idx = mounted.indexOf(m);
      if (idx >= 0) mounted.splice(idx, 1);
      obs.error(err, { where: 'ui.panel.load', panel: id });
    },
    onMountError(err) {
      el.remove();
      const idx = mounted.indexOf(m);
      if (idx >= 0) mounted.splice(idx, 1);
      obs.error(err, { where: 'ui.panel.mount', panel: id });
    },
  });

  for (const entry of entries) {
    const meta: Panel =
      entry.kind === 'eager'
        ? entry.panel
        : {
            id: entry.id,
            area: entry.area,
            order: entry.order,
            devOnly: entry.devOnly,
            mount: () => ({}),
          };
    const el = doc.createElement('section');
    el.className = `aw-panel aw-p-${meta.id}`;
    el.dataset.panel = meta.id;
    if (entry.kind !== 'eager' || meta.toggled) el.hidden = true;
    areas.get(meta.area)?.append(el);
    const m: Mounted = { panel: meta, el, inst: {}, dirty: entry.kind === 'eager' };
    const ctx: PanelContext = {
      api: panelApi,
      state,
      el,
      toast,
      invalidate: () => {
        m.dirty = true;
        schedule();
      },
      set: update,
    };
    if (entry.kind === 'dormant') {
      m.inst = installDormantStub(entry.spec, ctx, createLazyHandlers(m, el, meta.id));
      mounted.push(m);
      continue;
    }
    if (entry.kind === 'conditional') {
      const slot = installConditionalStub(entry.spec, ctx, createLazyHandlers(m, el, meta.id));
      m.inst = slot.panelInst;
      mounted.push(m);
      pendingConditionals.add(slot.check);
      continue;
    }
    try {
      m.inst = entry.panel.mount(ctx) ?? {};
    } catch (err) {
      el.remove();
      obs.error(err, { where: 'ui.panel.mount', panel: meta.id });
      continue;
    }
    mounted.push(m);
  }
  probeConditionals();

  let hudShown = false;
  let cleanView = false;
  let pointerLocked = false;
  let lockHintTimer: ReturnType<typeof setTimeout> | undefined;
  const hideLockHint = () => {
    clearTimeout(lockHintTimer);
    lockHintTimer = undefined;
    lockHintEl.classList.remove('aw-show');
  };
  const hintStore = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
    try {
      return api.storage ?? doc.defaultView?.localStorage ?? null;
    } catch {
      return null;
    }
  };
  const readHintCount = (key: string): number => {
    try {
      const n = Number(hintStore()?.getItem(key) ?? 0);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch {
      return 0;
    }
  };
  const bumpHintCount = (key: string): void => {
    try {
      hintStore()?.setItem(key, String(readHintCount(key) + 1));
    } catch {
      // Private mode or a full store: the hint just keeps its first-time length.
    }
  };
  let lastKeyMs = Number.NEGATIVE_INFINITY;
  const onAnyKey = () => {
    lastKeyMs = Date.now();
  };
  doc.addEventListener('keydown', onAnyKey, true);
  /**
   * Pointer lock ended with no key of ours behind it while the page still has focus: the
   * player pressed Esc (the browser swallows that key). Tell them once about Tab.
   */
  const maybeEscTip = () => {
    if (suppressLockHint || cleanView) return;
    if (Date.now() - lastKeyMs < LOCK_KEY_EXPLAINS_MS) return;
    try {
      if (doc.visibilityState === 'hidden' || !doc.hasFocus()) return;
    } catch {
      return;
    }
    if (readHintCount(LOCK_ESC_TIP_KEY) > 0) return;
    bumpHintCount(LOCK_ESC_TIP_KEY);
    toast(LOCK_ESC_TIP);
  };
  const syncLock = () => {
    if (destroyed) return;
    let nextLocked = false;
    try {
      nextLocked = api.isPointerLocked
        ? Boolean(api.isPointerLocked())
        : doc.pointerLockElement != null;
    } catch (err) {
      obs.error(err, { where: 'ui.syncLock' });
      nextLocked = doc.pointerLockElement != null;
    }
    const entered = nextLocked && !pointerLocked;
    const left = !nextLocked && pointerLocked;
    pointerLocked = nextLocked;
    if (left) maybeEscTip();
    host.classList.toggle('aw-locked', pointerLocked);
    if (entered) {
      const active = doc.activeElement;
      if (active instanceof HTMLElement && host.contains(active)) active.blur();
    }
    if (!pointerLocked || cleanView || suppressLockHint) {
      hideLockHint();
      return;
    }
    if (entered) {
      lockHintEl.classList.add('aw-show');
      clearTimeout(lockHintTimer);
      const first = readHintCount(LOCK_HINT_SEEN_KEY) < LOCK_HINT_FIRST_COUNT;
      if (first) bumpHintCount(LOCK_HINT_SEEN_KEY);
      lockHintTimer = setTimeout(hideLockHint, first ? LOCK_HINT_FIRST_MS : LOCK_HINT_MS);
    }
  };

  let lastScrimAlpha = '';
  const syncScrim = () => {
    const nextAlpha = formatScrimAlpha(state.sceneLuminance);
    if (nextAlpha !== lastScrimAlpha) {
      lastScrimAlpha = nextAlpha;
      host.style.setProperty('--aw-bg-alpha', nextAlpha);
    }
  };

  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    if (destroyed) return;
    last = performance.now();
    // Sync scrim even in cleanView so the still-visible `.aw-restore` pill stays contrast-safe.
    syncScrim();
    changed.delete('sceneLuminance');
    if (cleanView) return;
    const t0 = last;
    const any = changed.size > 0;
    for (const m of mounted) {
      if (!(m.dirty || any) || m.el.hidden) continue;
      const all = m.dirty;
      m.dirty = false;
      try {
        m.inst.render?.(all ? ALL : changed);
      } catch (err) {
        obs.error(err, { where: 'ui.panel.render', panel: m.panel.id });
      }
    }
    changed.clear();
    updateHist.add(Math.max(0, performance.now() - t0));
  }

  const applyHud = (show: boolean, doSchedule: boolean) => {
    if (destroyed) return;
    hudShown = show;
    for (const m of mounted) {
      if (!m.panel.toggled) continue;
      m.el.hidden = !show;
      try {
        m.inst.setVisible?.(show && !cleanView);
      } catch (err) {
        obs.error(err, { where: 'ui.panel.setVisible', panel: m.panel.id });
      }
      if (show) m.dirty = true;
    }
    if (doSchedule && show && !cleanView) schedule();
  };
  const toggleHud = (show = !hudShown) => applyHud(show, true);

  const toggleCleanView = (clean = !cleanView) => {
    if (destroyed || clean === cleanView) return;
    const hadRestoreFocus = doc.activeElement === restoreBtn;
    cleanView = clean;
    host.classList.toggle('aw-clean', cleanView);
    for (const el of areas.values()) el.hidden = cleanView;
    restoreBtn.hidden = !cleanView;
    lockHintEl.hidden = cleanView || suppressLockHint;
    if (cleanView) hideLockHint();
    for (const m of mounted) {
      if (m.panel.toggled) {
        try {
          m.inst.setVisible?.(!cleanView && hudShown);
        } catch (err) {
          obs.error(err, { where: 'ui.panel.setVisible', panel: m.panel.id });
        }
      }
      if (!cleanView && !m.el.hidden) m.dirty = true;
    }
    if (!cleanView) {
      schedule();
      if (hadRestoreFocus) {
        const first = firstFocusable(host, '.aw-area button, .aw-area select, .aw-area input');
        first?.focus();
      }
    }
  };

  restoreBtn.addEventListener('click', () => toggleCleanView(false));

  const focusPanel = (panelId: string): boolean => {
    if (destroyed) return false;
    const entry = mounted.find((m) => m.panel.id === panelId && !m.el.hidden);
    if (!entry) return false;
    if (cleanView) toggleCleanView(false);
    try {
      if (api.exitPointerLock) {
        api.exitPointerLock();
      } else if (doc.pointerLockElement != null && typeof doc.exitPointerLock === 'function') {
        doc.exitPointerLock();
      }
    } catch {
      // Ignore SecurityError / InvalidStateError if pointer lock cannot be released.
    }
    const collapse = entry.el.querySelector<HTMLButtonElement>(
      'button.aw-collapse[aria-expanded="false"]',
    );
    collapse?.click();
    const control =
      firstFocusable(entry.el, '.aw-body select, .aw-body button, .aw-body input') ??
      firstFocusable(entry.el, 'button, select, input');
    control?.focus();
    return true;
  };

  // Focus boundary: keys, clicks and wheel turns aimed at the overlay's controls stop here,
  // so game input (listening on the window) does not also act on them: Space on a button
  // must press the button, not jump, and a click must not take the pointer lock. Key-ups
  // still pass, so a key held before focus moved is released. Backquote, H and panel hotkeys
  // are handled here, since they no longer reach the document; Escape blurs back to the world.
  const hasOpenDialog = (allowSheet = false): boolean => {
    if (typeof doc.querySelector !== 'function') return false;
    try {
      const dialogSel = allowSheet ? 'dialog[open]:not(.aw-sheet)' : 'dialog[open]';
      const ariaSel = allowSheet
        ? '[role="dialog"][aria-modal="true"]:not([hidden]):not(.aw-sheet)'
        : '[role="dialog"][aria-modal="true"]:not([hidden])';
      return doc.querySelector(dialogSel) != null || doc.querySelector(ariaSel) != null;
    } catch {
      return false;
    }
  };

  const isCleanViewRootActive = (): boolean =>
    cleanView ||
    host.classList.contains('aw-clean') ||
    Boolean(doc.documentElement?.classList?.contains?.('aw-clean')) ||
    Boolean(doc.body?.classList?.contains?.('aw-clean'));

  const stop = (e: Event) => e.stopPropagation();
  const onOverlayKey = (e: KeyboardEvent) => {
    if (isImeComposing(e)) {
      e.stopPropagation();
      return;
    }
    if (e.code === 'Escape' && !e.defaultPrevented) {
      const active = doc.activeElement;
      if (
        active instanceof HTMLElement &&
        host.contains(active) &&
        !active.closest('dialog[open]') &&
        !hasOpenDialog()
      ) {
        active.blur();
        e.preventDefault();
      }
    } else if (
      e.code === 'Backquote' ||
      e.code === 'KeyH' ||
      e.code === 'KeyG' ||
      Object.hasOwn(PANEL_HOTKEYS, e.code) ||
      presetHotkeyIndex(e) >= 0
    ) {
      onKey(e);
    }
    e.stopPropagation();
  };
  host.addEventListener('keydown', onOverlayKey);
  for (const type of ['pointerdown', 'mousedown', 'wheel', 'contextmenu'] as const) {
    host.addEventListener(type, stop);
  }

  const isShaderDebugActive = (): boolean =>
    (state.address?.flags?.includes('shader-debug') ?? false) ||
    searchHasFlag(readWindowSearch(doc), 'shader-debug');

  const onKey = (e: KeyboardEvent) => {
    if (
      destroyed ||
      isImeComposing(e) ||
      e.defaultPrevented ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    ) {
      return;
    }
    if (isTypingTarget(e.target) || isTypingTarget(doc.activeElement)) return;
    if (e.code === 'Backquote') {
      if (e.shiftKey || hasOpenDialog()) return;
      toggleHud();
    } else if (e.code === 'KeyH') {
      if (e.shiftKey || hasOpenDialog()) return;
      toggleCleanView();
    } else if (e.shiftKey && e.code === 'KeyT') {
      // Shift+T always opens the Time panel, even when `?flags=quick-jump` captures bare `T`.
      if (!hasOpenDialog(true) && focusPanel('time')) {
        e.preventDefault();
      }
    } else if (!e.shiftKey) {
      const panelId = Object.hasOwn(PANEL_HOTKEYS, e.code) ? PANEL_HOTKEYS[e.code] : undefined;
      if (panelId && !hasOpenDialog(true) && focusPanel(panelId)) {
        e.preventDefault();
        return;
      }
      if (e.code === 'KeyG' && api.setCraftTier) {
        if (isCleanViewRootActive() || hasOpenDialog()) {
          return;
        }
        const cur = state.craft ?? defaultCraftTelemetry('none', false);
        const nextTier = nextCraftTier(cur.tier);
        try {
          api.setCraftTier(nextTier);
        } catch (err) {
          obs.error(err, { where: 'ui.setCraftTier' });
          return;
        }
        update({ craft: defaultCraftTelemetry(nextTier, cur.reducedMotion) });
        toast(`Craft: ${craftTierLabel(nextTier)}`);
        e.preventDefault();
        return;
      }
      const digitIndex = presetHotkeyIndex(e);
      if (digitIndex >= 0) {
        if (isCleanViewRootActive() || hasOpenDialog() || isShaderDebugActive()) {
          return;
        }
        const preset = orderedTourPresets(api.presets)[digitIndex];
        if (preset && api.switchPreset) {
          try {
            api.switchPreset(preset.id, { preserveView: true });
          } catch (err) {
            obs.error(err, { where: 'ui.switchPreset' });
            return;
          }
          e.preventDefault();
        }
      }
    }
  };
  const onSceneLuminance = (e: Event) => {
    if (destroyed) return;
    const detail = (e as CustomEvent<unknown>).detail;
    if (detail === undefined) {
      update({ sceneLuminance: undefined });
    } else if (typeof detail === 'number' && Number.isFinite(detail)) {
      update({ sceneLuminance: detail });
    }
  };
  doc.addEventListener('keydown', onKey);
  doc.addEventListener('pointerlockchange', syncLock);
  doc.addEventListener(SCENE_LUMINANCE_EVENT, onSceneLuminance);
  syncLock();

  if (api.dev) applyHud(true, false);
  flush();

  return {
    update,
    sink: {
      name: 'ui',
      write(records: readonly ObsRecord[]) {
        if (destroyed) return;
        for (const m of mounted) {
          try {
            m.inst.records?.(records);
          } catch (err) {
            obs.error(err, { where: 'ui.panel.records', panel: m.panel.id });
          }
        }
      },
    },
    toggleHud,
    toggleCleanView,
    flush,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      pendingConditionals.clear();
      while (areaObservers.length > 0) {
        areaObservers.pop()?.disconnect();
      }
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(toastTimer);
      toastTimer = undefined;
      clearTimeout(lockHintTimer);
      lockHintTimer = undefined;
      doc.removeEventListener('keydown', onKey);
      doc.removeEventListener('keydown', onAnyKey, true);
      doc.removeEventListener('pointerlockchange', syncLock);
      doc.removeEventListener(SCENE_LUMINANCE_EVENT, onSceneLuminance);
      host.removeEventListener('keydown', onOverlayKey);
      for (const type of ['pointerdown', 'mousedown', 'wheel', 'contextmenu'] as const) {
        host.removeEventListener(type, stop);
      }
      for (const m of mounted) {
        try {
          m.inst.destroy?.();
        } catch (err) {
          obs.error(err, { where: 'ui.panel.destroy', panel: m.panel.id });
        }
      }
      host.remove();
    },
  };
}
