// The overlay: four corner areas of panels over the canvas, one DOM update pass at most
// every 250 ms, a toast line, backquote for the HUD, and H for clean view.
import { type ObsRecord, UI_UPDATE_METRIC } from '@arcward/core';
import { obs } from '@arcward/obs';
import { RELEASE_GAME_INPUT_EVENT } from './dom.ts';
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

/** The DOM is updated at most this often (task: at most 4 times a second). */
export const UI_UPDATE_MS = 250;
const TOAST_MS = 2500;
const LOCK_HINT_MS = 3500;
const PANEL_HOTKEYS: Readonly<Record<string, string>> = {
  KeyM: 'ring-picker',
  KeyR: 'ring-picker',
  KeyT: 'time',
  KeyK: 'share',
};
/** Passed to `render` when everything should be drawn. */
const ALL: ReadonlySet<keyof UiState> = new Set();
const AREAS: readonly PanelArea[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

/** Every panel in `panels/<name>/panel.ts`, sorted by area order then id. */
export function discoverPanels(): Panel[] {
  const mods = import.meta.glob<{ default: Panel }>('./panels/*/panel.ts', { eager: true });
  return Object.values(mods)
    .map((m) => m.default)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

const TYPING_ROLES = new Set(['textbox', 'searchbox', 'combobox']);
const NON_TYPING_INPUTS = new Set(['range', 'button', 'checkbox', 'radio', 'submit', 'reset']);

interface ElementLike {
  isContentEditable?: unknown;
  tagName?: unknown;
  type?: unknown;
  hidden?: unknown;
  disabled?: unknown;
  blur?: unknown;
  getAttribute?(name: string): unknown;
  closest?(selector: string): Element | null;
}

function eventTarget(e: Event): EventTarget | null {
  if (typeof e.composedPath === 'function') {
    const path = e.composedPath();
    if (Array.isArray(path) && path.length > 0) return path[0] ?? e.target ?? null;
  }
  return e.target ?? null;
}

function isHtmlEl(v: unknown): v is HTMLElement {
  if (!v || typeof v !== 'object') return false;
  if (typeof HTMLElement !== 'undefined') return v instanceof HTMLElement;
  return typeof (v as ElementLike).blur === 'function';
}

function hostContains(host: HTMLElement, el: EventTarget | null): boolean {
  if (!el || typeof host.contains !== 'function') return false;
  if (el === host) return true;
  if (typeof Node !== 'undefined') return el instanceof Node && host.contains(el);
  return typeof el === 'object' && host.contains(el as Node);
}

function hasModal(doc: Document, includeSheet: boolean): boolean {
  if (typeof doc.querySelector !== 'function') return false;
  const selector = includeSheet
    ? 'dialog[open], [aria-modal="true"]'
    : 'dialog[open]:not(.aw-sheet), [aria-modal="true"]:not(.aw-sheet)';
  return doc.querySelector(selector) !== null;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const t = target as ElementLike;
  if (t.isContentEditable === true) return true;
  const tag = typeof t.tagName === 'string' ? t.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = typeof t.type === 'string' ? t.type.toLowerCase() : '';
    return !NON_TYPING_INPUTS.has(type);
  }
  if (typeof t.getAttribute === 'function') {
    const ce = t.getAttribute('contenteditable');
    if (typeof ce === 'string') {
      const norm = ce.trim().toLowerCase();
      if (norm === '' || norm === 'true' || norm === 'plaintext-only') return true;
    }
    const role = t.getAttribute('role');
    if (typeof role === 'string' && TYPING_ROLES.has(role.trim().toLowerCase())) return true;
  }
  return false;
}

function appendChildren(parent: HTMLElement, ...children: Node[]): void {
  if (typeof parent.append === 'function') {
    parent.append(...children);
  } else if (typeof parent.appendChild === 'function') {
    for (const child of children) parent.appendChild(child);
  }
}

function safeRun(fn: () => void, report = false): void {
  try {
    fn();
  } catch (err) {
    if (report) obs.error(err);
  }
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
  if (el.hidden || el.closest?.('[hidden]')) return false;
  return !(el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement).disabled;
}

function firstFocusable(container: ParentNode, selector: string): HTMLElement | null {
  if (typeof container?.querySelectorAll !== 'function') return null;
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
export function mountUi(root: HTMLElement, api: UiApi, options: MountOptions = {}): UiHandle {
  if (!root || typeof root !== 'object') {
    throw new TypeError('mountUi: root element is required');
  }
  const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('mountUi: ownerDocument with createElement is required');
  }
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
  appendChildren(host, style);
  const areas = new Map<PanelArea, HTMLElement>();
  for (const a of AREAS) {
    const el = doc.createElement('div');
    el.className = `aw-area aw-${a}`;
    areas.set(a, el);
    appendChildren(host, el);
  }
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
  appendChildren(restoreBtn, restoreLabel, restoreKey);
  appendChildren(host, restoreBtn);

  const suppressLockHint =
    api.showLockHint === false ||
    new URLSearchParams(doc.defaultView?.location?.search ?? '').get('benchShot') === '1';
  const lockHintEl = doc.createElement('div');
  lockHintEl.className = 'aw-lock-hint';
  lockHintEl.setAttribute('aria-hidden', 'true');
  lockHintEl.textContent = 'Tab for cursor · Hold Alt to peek · Esc to exit';
  if (suppressLockHint) lockHintEl.hidden = true;
  appendChildren(host, lockHintEl);

  const toastEl = doc.createElement('div');
  toastEl.className = 'aw-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  appendChildren(host, toastEl);
  appendChildren(root, host);

  let destroyed = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const toast = (text: string) => {
    if (destroyed) return;
    toastEl.textContent = text;
    toastEl.classList?.add('aw-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = undefined;
      if (!destroyed) toastEl.classList?.remove('aw-show');
    }, TOAST_MS);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Number.NEGATIVE_INFINITY;
  const schedule = () => {
    if (destroyed || timer !== undefined) return;
    const wait = Math.max(0, last + UI_UPDATE_MS - performance.now());
    timer = setTimeout(flush, wait);
  };

  const update = (change: Partial<UiState>) => {
    if (destroyed || !change || typeof change !== 'object') return;
    for (const k of Object.keys(change) as (keyof UiState)[]) {
      if (state[k] === change[k]) continue;
      (state as unknown as Record<string, unknown>)[k] = change[k];
      changed.add(k);
    }
    if (changed.size > 0) schedule();
  };

  const releaseGameInput = () => {
    if (typeof Event === 'function' && typeof host.dispatchEvent === 'function') {
      safeRun(() => host.dispatchEvent(new Event(RELEASE_GAME_INPUT_EVENT)));
    }
    api.releaseGameInput?.();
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

  const mounted: Mounted[] = [];
  const rawPanels = Array.isArray(options.panels) ? options.panels : discoverPanels();
  const panels = rawPanels.filter(
    (p) => p && typeof p.mount === 'function' && (api.dev || !p.devOnly),
  );
  for (const panel of panels) {
    const el = doc.createElement('section');
    el.className = `aw-panel aw-p-${panel.id}`;
    if (el.dataset) el.dataset.panel = panel.id;
    else el.setAttribute?.('data-panel', panel.id);
    if (panel.toggled) el.hidden = true;
    const area = areas.get(panel.area);
    if (area) appendChildren(area, el);
    const m: Mounted = { panel, el, inst: {}, dirty: true };
    const ctx: PanelContext = {
      api: panelApi,
      state,
      el,
      toast,
      invalidate: () => {
        if (destroyed) return;
        m.dirty = true;
        schedule();
      },
      set: update,
    };
    try {
      m.inst = panel.mount(ctx) ?? {};
      mounted.push(m);
    } catch (err) {
      obs.error(err);
      safeRun(() => el.remove?.());
    }
  }

  let hudShown = false;
  let cleanView = false;
  let pointerLocked = false;
  let lockHintTimer: ReturnType<typeof setTimeout> | undefined;
  const hideLockHint = () => {
    clearTimeout(lockHintTimer);
    lockHintTimer = undefined;
    lockHintEl.classList?.remove('aw-show');
  };
  const syncLock = () => {
    if (destroyed) return;
    const nextLocked = api.isPointerLocked ? api.isPointerLocked() : doc.pointerLockElement != null;
    const entered = nextLocked && !pointerLocked;
    pointerLocked = nextLocked;
    host.classList?.toggle('aw-locked', pointerLocked);
    if (entered) {
      const active = doc.activeElement;
      if (isHtmlEl(active) && hostContains(host, active)) active.blur();
    }
    if (!pointerLocked || cleanView || suppressLockHint) {
      hideLockHint();
      return;
    }
    if (entered) {
      lockHintEl.classList?.add('aw-show');
      clearTimeout(lockHintTimer);
      lockHintTimer = setTimeout(hideLockHint, LOCK_HINT_MS);
    }
  };

  let lastScrimAlpha = '';
  const syncScrim = () => {
    const nextAlpha = formatScrimAlpha(state.sceneLuminance);
    if (nextAlpha !== lastScrimAlpha) {
      lastScrimAlpha = nextAlpha;
      host.style?.setProperty?.('--aw-bg-alpha', nextAlpha);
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
      safeRun(() => m.inst.render?.(all ? ALL : changed), true);
    }
    changed.clear();
    updateHist.add(performance.now() - t0);
  }

  const applyHud = (show: boolean, doSchedule: boolean) => {
    if (destroyed) return;
    hudShown = show;
    for (const m of mounted) {
      if (!m.panel.toggled) continue;
      m.el.hidden = !show;
      safeRun(() => m.inst.setVisible?.(show && !cleanView), true);
      if (show) m.dirty = true;
    }
    if (doSchedule && show && !cleanView) schedule();
  };
  const toggleHud = (show = !hudShown) => applyHud(show, true);

  const toggleCleanView = (clean = !cleanView) => {
    if (destroyed || clean === cleanView) return;
    const hadRestoreFocus = doc.activeElement === restoreBtn;
    cleanView = clean;
    host.classList?.toggle('aw-clean', cleanView);
    for (const el of areas.values()) el.hidden = cleanView;
    restoreBtn.hidden = !cleanView;
    lockHintEl.hidden = cleanView || suppressLockHint;
    if (cleanView) hideLockHint();
    for (const m of mounted) {
      if (m.panel.toggled) safeRun(() => m.inst.setVisible?.(!cleanView && hudShown), true);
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
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement != null && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
    const collapse =
      typeof entry.el.querySelector === 'function'
        ? entry.el.querySelector<HTMLButtonElement>('button.aw-collapse[aria-expanded="false"]')
        : null;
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
  const stop = (e: Event) => e.stopPropagation();
  const onOverlayKey = (e: KeyboardEvent) => {
    if (destroyed) return;
    if (e.code === 'Escape' && !e.defaultPrevented && !e.isComposing) {
      const active = doc.activeElement;
      if (
        isHtmlEl(active) &&
        hostContains(host, active) &&
        !active.closest?.('dialog[open], [aria-modal="true"]') &&
        !hasModal(doc, true)
      ) {
        active.blur();
        e.preventDefault();
      }
    } else if (
      e.code === 'Backquote' ||
      e.code === 'KeyH' ||
      e.code === 'KeyG' ||
      e.code in PANEL_HOTKEYS ||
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
    (state.address?.flags?.includes?.('shader-debug') ?? false) ||
    searchHasFlag(doc.defaultView?.location?.search ?? '', 'shader-debug');

  const onKey = (e: KeyboardEvent) => {
    if (
      destroyed ||
      e.isComposing ||
      e.defaultPrevented ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    ) {
      return;
    }
    if (isTypingTarget(eventTarget(e)) || isTypingTarget(doc.activeElement)) return;
    if (e.code === 'Backquote') {
      if (e.shiftKey || hasModal(doc, true)) return;
      toggleHud();
    } else if (e.code === 'KeyH') {
      if (e.shiftKey || hasModal(doc, true)) return;
      toggleCleanView();
    } else if (!e.shiftKey) {
      const panelId = PANEL_HOTKEYS[e.code];
      if (panelId && !hasModal(doc, false) && focusPanel(panelId)) {
        e.preventDefault();
        return;
      }
      if (e.code === 'KeyG' && api.setCraftTier) {
        if (cleanView || host.classList?.contains('aw-clean') || hasModal(doc, true)) {
          return;
        }
        const cur = state.craft ?? defaultCraftTelemetry('none', false);
        const nextTier = nextCraftTier(cur.tier);
        api.setCraftTier(nextTier);
        update({ craft: defaultCraftTelemetry(nextTier, cur.reducedMotion) });
        toast(`Craft: ${craftTierLabel(nextTier)}`);
        e.preventDefault();
        return;
      }
      const digitIndex = presetHotkeyIndex(e);
      if (digitIndex >= 0) {
        if (
          cleanView ||
          host.classList?.contains('aw-clean') ||
          hasModal(doc, true) ||
          isShaderDebugActive()
        ) {
          return;
        }
        const presets = Array.isArray(api.presets) ? api.presets : [];
        const preset = orderedTourPresets(presets)[digitIndex];
        if (preset && api.switchPreset) {
          api.switchPreset(preset.id, { preserveView: true });
          e.preventDefault();
        }
      }
    }
  };
  const onSceneLuminance = (e: Event) => {
    if (destroyed || !e || typeof e !== 'object') return;
    const detail = (e as CustomEvent<unknown>).detail;
    if (detail === undefined || detail === null) {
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
        for (const m of mounted) safeRun(() => m.inst.records?.(records), true);
      },
    },
    toggleHud,
    toggleCleanView,
    flush,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(toastTimer);
      toastTimer = undefined;
      clearTimeout(lockHintTimer);
      lockHintTimer = undefined;
      safeRun(() => doc.removeEventListener('keydown', onKey));
      safeRun(() => doc.removeEventListener('pointerlockchange', syncLock));
      safeRun(() => doc.removeEventListener(SCENE_LUMINANCE_EVENT, onSceneLuminance));
      safeRun(() => host.removeEventListener('keydown', onOverlayKey));
      for (const type of ['pointerdown', 'mousedown', 'wheel', 'contextmenu'] as const) {
        safeRun(() => host.removeEventListener(type, stop));
      }
      for (const m of mounted) safeRun(() => m.inst.destroy?.(), true);
      safeRun(() => host.remove?.());
    },
  };
}
