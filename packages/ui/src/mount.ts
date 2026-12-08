// The overlay: four corner areas of panels over the canvas, one DOM update pass at most
// every 250 ms, a toast line, and the backquote key for the HUD.
import { type ObsRecord, UI_UPDATE_METRIC } from '@arcward/core';
import { obs } from '@arcward/obs';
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
  const doc = root.ownerDocument;
  const updateHist = obs.hist(UI_UPDATE_METRIC);
  const state: UiState = { ...api.initial };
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
  const toastEl = doc.createElement('div');
  toastEl.className = 'aw-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  host.append(toastEl);
  root.append(host);

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const toast = (text: string) => {
    toastEl.textContent = text;
    toastEl.classList.add('aw-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('aw-show'), TOAST_MS);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Number.NEGATIVE_INFINITY;
  const schedule = () => {
    if (timer !== undefined) return;
    const wait = Math.max(0, last + UI_UPDATE_MS - performance.now());
    timer = setTimeout(flush, wait);
  };

  const update = (change: Partial<UiState>) => {
    for (const k of Object.keys(change) as (keyof UiState)[]) {
      if (state[k] === change[k]) continue;
      (state as unknown as Record<string, unknown>)[k] = change[k];
      changed.add(k);
    }
    if (changed.size > 0) schedule();
  };

  const mounted: Mounted[] = [];
  const panels = (options.panels ?? discoverPanels()).filter((p) => api.dev || !p.devOnly);
  for (const panel of panels) {
    const el = doc.createElement('section');
    el.className = `aw-panel aw-p-${panel.id}`;
    el.dataset.panel = panel.id;
    if (panel.toggled) el.hidden = true;
    areas.get(panel.area)?.append(el);
    const m: Mounted = { panel, el, inst: {}, dirty: true };
    const ctx: PanelContext = {
      api,
      state,
      el,
      toast,
      invalidate: () => {
        m.dirty = true;
        schedule();
      },
      set: update,
    };
    m.inst = panel.mount(ctx);
    mounted.push(m);
  }

  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    last = performance.now();
    const t0 = last;
    const any = changed.size > 0;
    for (const m of mounted) {
      if (!(m.dirty || any) || m.el.hidden) continue;
      const all = m.dirty;
      m.dirty = false;
      m.inst.render?.(all ? ALL : changed);
    }
    changed.clear();
    updateHist.add(performance.now() - t0);
  }

  let hudShown = false;
  const toggleHud = (show = !hudShown) => {
    hudShown = show;
    for (const m of mounted) {
      if (!m.panel.toggled) continue;
      m.el.hidden = !show;
      m.inst.setVisible?.(show);
      if (show) m.dirty = true;
    }
    if (show) schedule();
  };

  // Focus boundary: keys, clicks and wheel turns aimed at the overlay's controls stop here,
  // so game input (listening on the window) does not also act on them: Space on a button
  // must press the button, not jump, and a click must not take the pointer lock. Key-ups
  // still pass, so a key held before focus moved is released. Backquote is handled here,
  // since it no longer reaches the document.
  const stop = (e: Event) => e.stopPropagation();
  const onOverlayKey = (e: KeyboardEvent) => {
    if (e.code === 'Backquote') onKey(e);
    e.stopPropagation();
  };
  host.addEventListener('keydown', onOverlayKey);
  for (const type of ['pointerdown', 'mousedown', 'wheel', 'contextmenu'] as const) {
    host.addEventListener(type, stop);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Backquote' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === 'TEXTAREA' ||
        (t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text'))
    )
      return;
    toggleHud();
  };
  doc.addEventListener('keydown', onKey);

  if (api.dev) toggleHud(true);
  flush();

  return {
    update,
    sink: {
      name: 'ui',
      write(records: readonly ObsRecord[]) {
        for (const m of mounted) m.inst.records?.(records);
      },
    },
    toggleHud,
    flush,
    destroy() {
      clearTimeout(timer);
      clearTimeout(toastTimer);
      doc.removeEventListener('keydown', onKey);
      for (const m of mounted) m.inst.destroy?.();
      host.remove();
    },
  };
}
