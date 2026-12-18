// Controller actions, telemetry updates, and DOM/keyboard event handlers for starship-hangar.
import { type CraftTier, isCraftTier, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { FlightOverdriveHudDetail, UiCraftState } from '@arcward/ui';
import type { App } from '../../app.ts';
import { craftUiApi } from '../../craft/bridge.ts';
import { shouldHandlePanelEscape } from '../../keyboard-guards.ts';
import { BERTHS, berthView, clearBerths, visitBerths } from '../../starship-docks/berths.ts';
import {
  bookmarkLookRad,
  buildHangarBookmarks,
  computeHangarTelemetry,
  craftOptionForTier,
  formatAltitudeLabel,
  isHangarCleanViewActive,
  shouldToggleStarshipHangarHotkey,
} from '../model.ts';
import {
  type HangarBookmarkFilter,
  type HangarEventDetail,
  type HangarTelemetrySnapshot,
  STARSHIP_HANGAR_EVENT,
} from '../types.ts';
import {
  closeHangarDialog,
  renderHangarBookmarks,
  renderHangarState,
  showHangarDialog,
} from './dom.ts';
import { createDialogEscapeGuardDoc, focusTriggerIfVisible } from './guards.ts';
import type { HangarControllerContext } from './types.ts';

export function readViewAltM(app: App): number {
  try {
    const h = app.readCurrentView?.()?.pos?.h ?? app.readLiveView?.()?.pos?.h;
    return typeof h === 'number' && Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

export function createHangarActions(ctx: HangarControllerContext) {
  const { app, doc, win, copyText, state } = ctx;

  const emitEvent = (): void => {
    if (!win || typeof win.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    const detail: HangarEventDetail = {
      open: state.open,
      collapsed: state.collapsed,
      selectedTier: state.selectedTier,
      lastBookmarkId: state.lastBookmarkId,
    };
    try {
      win.dispatchEvent(new CustomEvent<HangarEventDetail>(STARSHIP_HANGAR_EVENT, { detail }));
    } catch {
      // Ignore dispatch failures in restricted test environments.
    }
  };

  const setStatus = (msg: string): void => {
    if (state.dom) state.dom.statusLine.textContent = msg;
  };

  const canInspect = (): boolean => {
    const gate = state.bookmarks.find((bm) => bm.id === 'orbital-gate-zenith');
    return Boolean(
      gate &&
        state.activeSpec &&
        Math.abs(gate.pos.u) + 100 < state.activeSpec.widthM / 2 &&
        app.flags?.includes('models') &&
        app.flags.includes('craft') &&
        typeof app.sim?.send === 'function',
    );
  };

  const syncBookmarks = (): void => {
    renderHangarBookmarks(
      doc,
      state.dom,
      state.bookmarks,
      state.filter,
      state.searchQuery,
      canInspect(),
    );
  };

  const syncState = (): void => {
    renderHangarState(state.dom, state);
  };

  const refreshTelemetry = (): HangarTelemetrySnapshot => {
    const viewAltM = readViewAltM(app);
    state.telemetry = computeHangarTelemetry({
      selectedTier: state.selectedTier,
      craft: state.latestCraft,
      overdrive: state.latestOverdrive,
      viewAltM,
      spec: state.activeSpec,
    });
    syncState();
    return state.telemetry;
  };

  const setCollapsed = (next: boolean): void => {
    if (state.stopped) return;
    const val = Boolean(next);
    if (state.collapsed === val) return;
    state.collapsed = val;
    syncState();
    emitEvent();
  };

  const setOpen = (next: boolean): void => {
    if (state.stopped) return;
    const val = Boolean(next);
    if (state.open === val) {
      syncState();
      return;
    }
    state.open = val;
    if (state.dom) {
      app.input?.releaseAll();
      if (state.open) {
        if (typeof app.exitPointerLock === 'function') {
          try {
            app.exitPointerLock();
          } catch {
            // Ignore pointer-lock exit errors in headless environments.
          }
        }
        showHangarDialog(state.dom.dialog);
      } else {
        closeHangarDialog(state.dom.dialog);
        focusTriggerIfVisible(doc, win, state.dom.openBtn);
      }
    }
    syncState();
    emitEvent();
  };

  const applyCraftBridgeTier = (tier: CraftTier): void => {
    const uiApi = craftUiApi(app);
    if (typeof uiApi.setCraftTier === 'function') {
      try {
        uiApi.setCraftTier(tier);
      } catch {
        // Isolate craft bridge errors so sim fallback still fires.
      }
    }
  };

  const selectCraftTier = (tier: CraftTier): void => {
    if (state.stopped || !isCraftTier(tier)) return;
    state.selectedTier = tier;
    const option = craftOptionForTier(tier);
    applyCraftBridgeTier(tier);
    if (typeof app.sim?.send === 'function') {
      try {
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: option.launchMode });
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier });
      } catch {
        // Isolate detached sim channels in tests.
      }
    }
    refreshTelemetry();
    setStatus(`Active craft set to ${option.label} (${option.speedBand}).`);
    emitEvent();
    try {
      obs.event('starship-hangar.select-craft', { tier });
    } catch {
      // Isolate telemetry errors.
    }
  };

  const setFilter = (next: HangarBookmarkFilter): void => {
    if (state.stopped) return;
    state.filter = next;
    syncState();
    syncBookmarks();
  };

  const setSearchQuery = (query: string): void => {
    if (state.stopped) return;
    state.searchQuery = query;
    if (state.dom && state.dom.searchInput.value !== query) {
      state.dom.searchInput.value = query;
    }
    syncBookmarks();
  };

  const onSearchInput = (query: string): void => {
    state.searchQuery = query;
    syncBookmarks();
  };

  const jumpToBookmark = (id: string, visit?: (typeof BERTHS)[number] | 'depart'): boolean => {
    if (state.stopped) return false;
    const bm = state.bookmarks.find((entry) => entry.id === id);
    if (!bm || typeof app.sim?.send !== 'function') return false;
    const berth = visit === 'depart' ? undefined : visit;
    const spec = state.activeSpec;
    if (visit && (!spec || !canInspect())) return false;
    const tier = berth ? 'none' : bm.recommendedTier;
    try {
      app.input?.releaseAll();
      // Mounted physics owns walk mode. Mount *after* teleport so the craft
      // starts at the arrival eye, not inside the departing cradle.
      if (visit === 'depart') {
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
      } else {
        if (!berth) applyCraftBridgeTier(tier);
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier });
      }
      app.sim.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: berth ? berthView(bm.pos, berth) : bm.pos,
        look: berth ? [0, -Math.atan2(4.5, 18)] : bookmarkLookRad(bm),
      });
      if (visit === 'depart') {
        // The craft controller sends setCraftTier and yields autopilot. Do
        // not mount a second time via the raw channel on this path.
        const mount = craftUiApi(app).setCraftTier;
        if (mount) mount(tier);
        else app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier });
      }
    } catch {
      setStatus('Flight controls unavailable.');
      return false;
    }
    if (berth && spec) visitBerths(app, bm.pos, spec.circumferenceM);
    state.lastBookmarkId = bm.id;
    state.selectedTier = tier;
    refreshTelemetry();
    setStatus(
      berth
        ? `Zenith berth ${berth.name} · Free flight`
        : `Jumped to ${bm.title} (${formatAltitudeLabel(bm.altitudeM)}).`,
    );
    emitEvent();
    try {
      obs.event('starship-hangar.jump', { bookmarkId: bm.id, category: bm.category });
    } catch {
      // Isolate telemetry errors.
    }
    return true;
  };

  const copyBookmarkUrl = async (
    id: string,
    variant: 'untouched' | 'shared',
  ): Promise<string | null> => {
    if (state.stopped) return null;
    const bm = state.bookmarks.find((entry) => entry.id === id);
    if (!bm) return null;
    const url = variant === 'shared' ? bm.sharedUrl : bm.untouchedUrl;
    try {
      await copyText(url);
      if (state.stopped) return null;
      setStatus(`Copied ${variant === 'shared' ? '/w/' : '/r/'} link for ${bm.title}.`);
    } catch {
      if (state.stopped) return null;
      setStatus(`Ready ${variant === 'shared' ? '/w/' : '/r/'} link: ${url}`);
    }
    return url;
  };

  const onNativeClose = (): void => {
    // Ignore stale queued 'close' events if the dialog has already been re-opened.
    if (state.stopped || !state.open || state.dom?.dialog.open) return;
    state.open = false;
    app.input?.releaseAll();
    syncState();
    focusTriggerIfVisible(doc, win, state.dom?.openBtn ?? null);
    emitEvent();
  };

  const onDialogBackdropClick = (ev: MouseEvent): void => {
    if (!state.dom || ev.target !== state.dom.dialog) return;
    // Ignore synthetic keyboard-triggered clicks with (0, 0) coordinates.
    if (ev.clientX === 0 && ev.clientY === 0) return;
    const rect = state.dom.dialog.getBoundingClientRect();
    const outside =
      ev.clientX < rect.left ||
      ev.clientX > rect.right ||
      ev.clientY < rect.top ||
      ev.clientY > rect.bottom;
    if (outside) {
      setOpen(false);
    }
  };

  const onBookmarkListClick = (ev: Event): void => {
    const target = ev.target as HTMLElement | null;
    const btn = target?.closest?.('button[data-action]') as HTMLButtonElement | null;
    if (!btn) return;
    const action = btn.dataset.action;
    const bmId = btn.dataset.bookmarkId;
    if (!bmId) return;
    if (action === 'inspect' && bmId === 'orbital-gate-zenith') {
      const berth = BERTHS.find((entry) => entry.modelId === btn.dataset.berth);
      if (berth && jumpToBookmark(bmId, berth)) setOpen(false);
    } else if (action === 'depart') {
      if (jumpToBookmark('orbital-gate-antipode', 'depart')) setOpen(false);
    } else if (action === 'jump') {
      jumpToBookmark(bmId);
    } else if (action === 'copy-r') {
      void copyBookmarkUrl(bmId, 'untouched');
    } else if (action === 'copy-w') {
      void copyBookmarkUrl(bmId, 'shared');
    }
  };

  const onWindowKeyDownCapture = (ev: KeyboardEvent): void => {
    if (state.stopped || !doc) return;
    if (state.open && !isHangarCleanViewActive(doc)) {
      const guardDoc = createDialogEscapeGuardDoc(doc, state.dom?.dialog ?? null);
      if (shouldHandlePanelEscape(ev, guardDoc)) {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        return;
      }
    }
    if (shouldToggleStarshipHangarHotkey(ev, doc, state.dom?.dialog ?? null)) {
      ev.preventDefault();
      ev.stopPropagation();
      setOpen(!state.open);
    }
  };

  const onOverdriveEvent = (ev: Event): void => {
    if (state.stopped) return;
    const custom = ev as CustomEvent<FlightOverdriveHudDetail | undefined>;
    const detail = custom.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const rec = detail as unknown as Record<string, unknown>;
    if (!Object.hasOwn(rec, 'active')) return;
    state.latestOverdrive = detail;
    const rawTier = Object.hasOwn(rec, 'tier') ? rec.tier : undefined;
    if (rec.active === true && isCraftTier(rawTier)) {
      state.selectedTier = rawTier;
    }
    refreshTelemetry();
  };

  const handleCraftUpdate = (nextCraft: UiCraftState): void => {
    if (state.stopped) return;
    state.latestCraft = nextCraft;
    if (isCraftTier(nextCraft.tier)) {
      state.selectedTier = nextCraft.tier;
    }
    refreshTelemetry();
  };

  const handleRingUpdate = (update: { spec: RingSpec; address: App['address'] }): void => {
    if (state.stopped) return;
    clearBerths(app);
    state.lastBookmarkId = null;
    state.activeSpec = update.spec;
    state.bookmarks = buildHangarBookmarks(state.activeSpec, update.address, app.flags);
    syncBookmarks();
    refreshTelemetry();
  };

  return {
    syncBookmarks,
    syncState,
    refreshTelemetry,
    setCollapsed,
    setOpen,
    selectCraftTier,
    setFilter,
    setSearchQuery,
    onSearchInput,
    jumpToBookmark,
    copyBookmarkUrl,
    onNativeClose,
    onDialogBackdropClick,
    onBookmarkListClick,
    onWindowKeyDownCapture,
    onOverdriveEvent,
    handleCraftUpdate,
    handleRingUpdate,
  };
}
