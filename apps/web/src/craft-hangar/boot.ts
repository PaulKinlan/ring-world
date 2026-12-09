import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate } from '../app.ts';
import { craftUiApi } from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type CraftLoadoutId,
  evaluateCraftEnvelope,
  getCraftLoadout,
  loadCraftHangarState,
  type RingPresetKey,
  saveCraftHangarState,
} from './catalog.ts';
import { type CraftHangarUiHandle, createCraftHangarUi } from './ui.ts';

export const CRAFT_HANGAR_FLAG = 'craft-hangar';

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Fall through cleanly if querySelector throws.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Collision-free hotkey guard for `Alt+Shift+G` (`KeyG` cycles craft tier / overlooks;
 * `Shift+G` opens Gear HUD). Protects IME, Shadow DOM targets, inputs, modals, and `.aw-clean`.
 */
export function shouldIgnoreCraftHangarHotkey(
  e: Pick<
    KeyboardEvent,
    | 'defaultPrevented'
    | 'repeat'
    | 'isComposing'
    | 'keyCode'
    | 'altKey'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'code'
    | 'target'
  > & { composedPath?: () => readonly EventTarget[] },
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyG') return true;
  if (hasCleanModeActive(doc)) return true;
  if (isModalBlocked(doc)) return true;

  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0];
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target)) return true;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

export interface AttachCraftHangarOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
}

export interface CraftHangarHandle {
  readonly ui: CraftHangarUiHandle;
  selectLoadout(id: CraftLoadoutId): void;
  selectPreset(preset: RingPresetKey): void;
  toggle(visible?: boolean): void;
  stop(): void;
}

function isBenchShotSearch(win: Pick<Window, 'location'> | undefined): boolean {
  try {
    return new URLSearchParams(win?.location?.search ?? '').get('benchShot') === '1';
  } catch {
    return false;
  }
}

export function attachCraftHangar(
  app: App,
  opts: AttachCraftHangarOptions = {},
): CraftHangarHandle {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  const initialState = loadCraftHangarState(opts.storage);
  let selectedId: CraftLoadoutId = initialState.selectedId;
  let ringPreset: RingPresetKey = initialState.ringPreset;

  const ui = createCraftHangarUi({
    doc,
    onSelectLoadout(id) {
      selectLoadout(id);
    },
    onSelectPreset(preset) {
      selectPreset(preset);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function render(): void {
    if (stopped) return;
    const metrics = evaluateCraftEnvelope(selectedId, activeSpec, ringPreset);
    ui.update(metrics, ringPreset);
  }

  function selectLoadout(id: CraftLoadoutId): void {
    if (stopped) return;
    selectedId = id;
    saveCraftHangarState({ selectedId, ringPreset }, opts.storage);
    const spec = getCraftLoadout(id);
    try {
      craftUiApi(app).setCraftTier?.(spec.craftTier);
    } catch {
      // Optional craft bridge isolation.
    }
    obs.event('craft_hangar.select', { loadout: id, preset: ringPreset });
    render();
    ui.setStatus(`Equipped loadout: ${spec.name} (${spec.boostSpeedMps} m/s boost).`);
  }

  function selectPreset(preset: RingPresetKey): void {
    if (stopped) return;
    ringPreset = preset;
    saveCraftHangarState({ selectedId, ringPreset }, opts.storage);
    render();
    ui.setStatus(`Evaluating flight envelope on ${preset} scale.`);
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    obs.event('craft_hangar.toggle', { visible: next });
    if (next) render();
  }

  const unsubs: Array<() => void> = [];
  if (typeof app.onRingChange === 'function') {
    unsubs.push(
      app.onRingChange((next: AppRingUpdate) => {
        if (stopped) return;
        activeSpec = next.spec;
        render();
      }),
    );
  }

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    if (e.code === 'Escape' && ui.isVisible()) {
      if (hasCleanModeActive(doc) || isModalBlocked(doc)) return;
      toggle(false);
      return;
    }
    if (shouldIgnoreCraftHangarHotkey(e, doc)) return;
    e.preventDefault();
    toggle();
  };

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onWindowKeyDown);
    unsubs.push(() => win.removeEventListener('keydown', onWindowKeyDown));
  }

  render();
  const startOpen = opts.initialVisible ?? !isBenchShotSearch(win);
  if (startOpen) {
    ui.setVisible(true);
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    while (unsubs.length > 0) {
      unsubs.pop()?.();
    }
    ui.destroy();
  }

  return {
    ui,
    selectLoadout,
    selectPreset,
    toggle,
    stop,
  };
}
