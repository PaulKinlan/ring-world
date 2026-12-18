// Lazy-loaded `?flags=starship-hangar` Arcward Starship Hangar & Orbital Flight Deck controller (#3112).
// Single non-overlapping collapsible card + native `<dialog>` drawer, craft selector
// (Foot / Wing-Suit / Flycycle / Starship), live Mach-cone & boost-overdrive telemetry,
// orbital jump gate / shade-square / rim-spire scenic teleport bookmarks (/r/ & /w/ URLs),
// `#5106`-clean `:has()` pill yield, `@media (forced-colors: active)` specificity parity,
// WCAG 2.2 AA contrast, capture `Escape` / `<dialog>` `'close'` / Clean View `focus()` guards,
// zero `innerHTML`, and idempotent `stop()`.
import { type CraftTier, isCraftTier } from '@arcward/core';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
  type UiCraftState,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry, subscribeCraftTelemetry } from '../craft/bridge.ts';
import { clearBerths } from '../starship-docks/berths.ts';
import { createHangarActions, readViewAltM } from './boot/actions.ts';
import {
  buildHangarDom,
  closeHangarDialog,
  STARSHIP_HANGAR_CSS,
  showHangarDialog,
} from './boot/dom.ts';
import { defaultCopyText } from './boot/guards.ts';
import type { HangarRuntimeState } from './boot/types.ts';
import { buildHangarBookmarks, computeHangarTelemetry } from './model.ts';
import type {
  AttachStarshipHangarOptions,
  HangarDeckState,
  StarshipHangarController,
} from './types.ts';

const TELEMETRY_POLL_MS = 500;

export { STARSHIP_HANGAR_CSS };

export function attachStarshipHangar(
  app: App,
  opts: AttachStarshipHangarOptions = {},
): StarshipHangarController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const copyText = opts.copyText ?? defaultCopyText;

  const latestCraft: UiCraftState | null = readLatestCraftTelemetry(app) ?? null;
  const selectedTier: CraftTier =
    latestCraft && isCraftTier(latestCraft.tier) ? latestCraft.tier : 'ship';
  const activeSpec = app.spec;
  const state: HangarRuntimeState = {
    stopped: false,
    open: Boolean(opts.initialOpen),
    collapsed: opts.initialCollapsed !== false,
    activeSpec,
    latestCraft,
    latestOverdrive: null,
    selectedTier,
    filter: 'all',
    searchQuery: '',
    lastBookmarkId: null,
    bookmarks: buildHangarBookmarks(activeSpec, app.address, app.flags),
    telemetry: computeHangarTelemetry({
      selectedTier,
      craft: latestCraft,
      overdrive: null,
      viewAltM: readViewAltM(app),
      spec: activeSpec,
    }),
    releaseStyle: null,
    dom: null,
  };

  const actions = createHangarActions({ app, doc, win, copyText, state });
  const mounted = buildHangarDom(doc, {
    onToggleCollapse: () => actions.setCollapsed(!state.collapsed),
    onToggleOpen: () => actions.setOpen(!state.open),
    onClose: () => actions.setOpen(false),
    onSelectCraft: actions.selectCraftTier,
    onSelectFilter: actions.setFilter,
    onSearchInput: actions.onSearchInput,
    onBookmarkListClick: actions.onBookmarkListClick,
    onNativeClose: actions.onNativeClose,
    onDialogBackdropClick: actions.onDialogBackdropClick,
  });
  if (mounted) {
    state.dom = mounted.dom;
    state.releaseStyle = mounted.releaseStyle;
  }
  actions.syncState();
  actions.syncBookmarks();
  if (state.open && state.dom) {
    showHangarDialog(state.dom.dialog);
  }

  const unsubCraft = subscribeCraftTelemetry(app, actions.handleCraftUpdate);
  const unsubRing =
    typeof app.onRingChange === 'function' ? app.onRingChange(actions.handleRingUpdate) : null;

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', actions.onWindowKeyDownCapture, true);
    win.addEventListener(FLIGHT_OVERDRIVE_EVENT, actions.onOverdriveEvent);
    if (typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        win.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_READY_EVENT));
      } catch {
        // Ignore replay request errors in synthetic environments.
      }
    }
  }

  const pollTimer =
    win && typeof win.setInterval === 'function'
      ? win.setInterval(() => {
          if (!state.stopped) actions.refreshTelemetry();
        }, TELEMETRY_POLL_MS)
      : null;

  const safeTeardown = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // Isolate teardown errors so DOM and <style> cleanup always completes.
    }
  };

  const stop = (): void => {
    if (state.stopped) return;
    state.stopped = true;
    clearBerths(app);
    if (pollTimer !== null && win && typeof win.clearInterval === 'function') {
      safeTeardown(() => win.clearInterval(pollTimer));
    }
    safeTeardown(() => unsubCraft());
    if (unsubRing) safeTeardown(() => unsubRing());
    if (win && typeof win.removeEventListener === 'function') {
      safeTeardown(() => win.removeEventListener('keydown', actions.onWindowKeyDownCapture, true));
      safeTeardown(() => win.removeEventListener(FLIGHT_OVERDRIVE_EVENT, actions.onOverdriveEvent));
    }
    if (state.dom) {
      const currentDom = state.dom;
      state.dom = null;
      safeTeardown(() => currentDom.dialog.removeEventListener('close', actions.onNativeClose));
      safeTeardown(() =>
        currentDom.dialog.removeEventListener('click', actions.onDialogBackdropClick),
      );
      safeTeardown(() =>
        currentDom.bookmarkList.removeEventListener('click', actions.onBookmarkListClick),
      );
      safeTeardown(() => closeHangarDialog(currentDom.dialog));
      safeTeardown(() => currentDom.dialog.remove());
      safeTeardown(() => currentDom.host.remove());
    }
    state.open = false;
    const rel = state.releaseStyle;
    state.releaseStyle = null;
    if (rel) safeTeardown(rel);
  };

  return {
    get open() {
      return state.open;
    },
    get collapsed() {
      return state.collapsed;
    },
    get selectedTier() {
      return state.selectedTier;
    },
    get telemetry() {
      return state.telemetry;
    },
    get bookmarks() {
      return state.bookmarks;
    },
    setOpen: actions.setOpen,
    setCollapsed: actions.setCollapsed,
    selectCraftTier: actions.selectCraftTier,
    setFilter: actions.setFilter,
    setSearchQuery: actions.setSearchQuery,
    jumpToBookmark: actions.jumpToBookmark,
    copyBookmarkUrl: actions.copyBookmarkUrl,
    refreshTelemetry: actions.refreshTelemetry,
    snapshot(): HangarDeckState {
      return {
        open: state.open,
        collapsed: state.collapsed,
        selectedTier: state.selectedTier,
        filter: state.filter,
        searchQuery: state.searchQuery,
        telemetry: state.telemetry,
        bookmarks: state.bookmarks,
        lastBookmarkId: state.lastBookmarkId,
      };
    },
    stop,
  };
}
