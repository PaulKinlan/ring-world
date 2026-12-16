// Lazy-loaded `?flags=fast-travel` Scenic Waypoint Warp & Express Transit controller (#331, #2219).
// Zero-overlap left-center pill (`left: 14px; top: 50%`), native centered `<dialog>`,
// deterministic nearby scenic scanner (lazy `@arcward/worldgen`), smooth 1.2s swoop-warp
// (`prefers-reduced-motion` instant snap), per-ring `localStorage` bookmarks, collision-free
// `Alt+Shift+2`, capture-phase `Escape`, WCAG 2.2 AA, zero `innerHTML`, and idempotent `stop()`.
import type { RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import { isCleanViewActive } from '../keyboard-guards.ts';
import {
  cleanupFastTravelDom,
  createEmptyFastTravelDomRefs,
  mountFastTravelDom,
} from './boot/dom.ts';
import { attachFastTravelEvents } from './boot/events.ts';
import {
  renderBookmarksSection,
  renderCuratedDestinationsSection,
  renderHistorySection,
  renderLiveDestinationsSection,
  renderScenicDestinationsSection,
  renderStripShortcutsSection,
} from './boot/render-cards.ts';
import { ensureFastTravelStyles, FAST_TRAVEL_CSS, releaseFastTravelStyles } from './boot/styles.ts';
import type {
  AttachFastTravelOptions,
  FastTravelController,
  FastTravelWarpOptions,
} from './boot/types.ts';
import { createFastTravelWarpCoordinator } from './boot/warp.ts';
import {
  type ArrivalProfileId,
  addFastTravelBookmark,
  buildBookmarkShareUrl,
  buildGeneratorCuratedDestinations,
  buildOneillAxisVistaShortcut,
  buildOneillLandStripShortcuts,
  FAST_TRAVEL_SWOOP_DURATION_MS,
  type FastTravelBookmark,
  type FastTravelCategoryId,
  type FastTravelHistoryEntry,
  type FastTravelPose,
  filterCuratedCatalogDestinations,
  formatDistanceM,
  getArrivalProfile,
  type HeightSampler,
  loadFastTravelBookmarks,
  removeFastTravelBookmark,
  type ScenicDestination,
  saveFastTravelBookmarks,
  scanScenicDestinations,
} from './model.ts';

export {
  type AttachFastTravelOptions,
  FAST_TRAVEL_CSS,
  type FastTravelController,
  type FastTravelWarpOptions,
};

function ringBookmarkKey(spec: RingSpec | undefined): string {
  if (!spec) return 'default';
  return `${spec.name || 'ring'}:${String(spec.seed ?? 0n)}:${spec.ends ?? 'rim'}:${spec.generator ?? 'ring-v1'}`;
}

/** Attaches the `?flags=fast-travel` Scenic Waypoint Warp & Express Transit controller. */
export function attachFastTravel(
  app: App,
  opts: AttachFastTravelOptions = {},
): FastTravelController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const storage =
    opts.storage !== undefined
      ? opts.storage
      : (() => {
          try {
            return win?.localStorage ?? null;
          } catch {
            return null;
          }
        })();
  const nowMs = opts.nowMs ?? (() => performance.now());
  const swoopDurationMs = Math.max(0, opts.swoopDurationMs ?? FAST_TRAVEL_SWOOP_DURATION_MS);

  let stopped = false;
  let open = false;
  let arrivalProfile: ArrivalProfileId = 'walk';
  let category: FastTravelCategoryId = 'all';
  let searchQuery = '';
  let destinations: readonly ScenicDestination[] = [];
  let curatedDestinations: readonly ScenicDestination[] = [];
  let stripShortcuts: readonly ScenicDestination[] = [];
  let axisVistaShortcut: ScenicDestination | null = null;
  let liveShelterBeacon: ScenicDestination | null = null;
  const liveOnlineRelays = new Map<string, ScenicDestination>();
  let history: readonly FastTravelHistoryEntry[] = [];
  let lastArrivalLabel = 'Starting Spot';
  let bookmarks: readonly FastTravelBookmark[] = loadFastTravelBookmarks(
    storage,
    ringBookmarkKey(app?.spec),
  );
  let lastViewPose: FastTravelPose = {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    mode: 'walk',
  };

  let cachedSamplerKey = '';
  let cachedSampler: HeightSampler | null = opts.sampleHeightM ?? null;

  const isReducedMotion = (): boolean => {
    if (opts.reducedMotion !== undefined) return opts.reducedMotion;
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  const readOriginPose = (): FastTravelPose => {
    try {
      const cur = app.readCurrentView?.();
      if (cur?.pos) {
        lastViewPose = {
          pos: { ...cur.pos },
          look: [cur.look[0], cur.look[1]],
          mode: cur.mode === 'fly' ? 'fly' : 'walk',
        };
      }
    } catch {
      // Fall back to last observed pose.
    }
    return lastViewPose;
  };

  const resolveHeightSampler = async (spec: RingSpec): Promise<HeightSampler> => {
    if (opts.sampleHeightM) return opts.sampleHeightM;
    const key = `${ringBookmarkKey(spec)}:${spec.circumferenceM}:${spec.widthM}:${spec.bands ?? 1}`;
    if (cachedSampler && cachedSamplerKey === key) return cachedSampler;
    try {
      const wg = await import('../shared/worldgen-height-shim.ts');
      const ctx = wg.ringContext(spec);
      const sampler: HeightSampler = (ts0, s, u) => wg.heightAt(ctx, ts0, s, u);
      cachedSamplerKey = key;
      cachedSampler = sampler;
      return sampler;
    } catch {
      return () => 0;
    }
  };

  const dom = createEmptyFastTravelDomRefs();
  const setStatus = (msg: string): void => {
    if (dom.statusEl) dom.statusEl.textContent = msg;
  };

  const copyPoseLink = (
    pose: Pick<FastTravelPose, 'pos' | 'mode' | 'look'>,
    label: string,
  ): void => {
    const spec = app?.spec;
    const C = spec?.circumferenceM ?? 262_144;
    const pathname = win?.location?.pathname ?? '/r/amber-hollow';
    const ringName = spec?.name ?? app?.address?.ring ?? 'amber-hollow';
    const url = buildBookmarkShareUrl(pathname, ringName, pose, spec ?? C, {
      overrides: app?.address?.overrides,
      flags: app?.address?.flags,
      gen: app?.address?.gen,
    });
    const copyFn =
      opts.copyText ??
      (async (txt: string) => {
        await globalThis.navigator?.clipboard?.writeText(txt);
      });
    void Promise.resolve(copyFn(url)).then(
      () => setStatus(`Copied link for "${label}": ${url}`),
      () => setStatus(`Share path for "${label}": ${url}`),
    );
  };

  const copyCurrentCoords = (): void => {
    if (stopped) return;
    copyPoseLink(readOriginPose(), 'current coordinates');
  };

  let closedByNativeEvent = false;
  const focusPillIfVisible = (): void => {
    if (!dom.pillBtn || isCleanViewActive(doc)) return;
    try {
      dom.pillBtn.focus?.();
    } catch {
      // Ignore focus errors on minimal DOM stubs.
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const isDomOpen = Boolean(dom.dialogEl?.open || dom.dialogEl?.hasAttribute?.('open'));
    if (open === next && (!dom.dialogEl || isDomOpen === next)) return;
    open = next;
    dom.pillBtn?.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (dom.dialogEl) {
      if (next) {
        if (typeof dom.dialogEl.showModal === 'function') {
          try {
            if (!dom.dialogEl.open) dom.dialogEl.showModal();
          } catch {
            dom.dialogEl.setAttribute('open', '');
          }
        } else {
          dom.dialogEl.setAttribute('open', '');
        }
        void refreshDestinations();
      } else {
        closedByNativeEvent = false;
        if (typeof dom.dialogEl.close === 'function' && dom.dialogEl.open) {
          dom.dialogEl.close();
        } else {
          dom.dialogEl.removeAttribute('open');
        }
        if (!closedByNativeEvent) {
          focusPillIfVisible();
        }
      }
    } else if (next) {
      void refreshDestinations();
    }
  };

  const getLiveDestinations = (): readonly ScenicDestination[] => {
    const out: ScenicDestination[] = [];
    if (liveShelterBeacon) out.push(liveShelterBeacon);
    for (const relay of liveOnlineRelays.values()) out.push(relay);
    return out;
  };

  const renderHistory = (): void => {
    renderHistorySection(
      doc,
      dom.backBtn,
      dom.breadcrumbEl,
      dom.historySectionEl,
      dom.historyList,
      history,
      (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
      (id) => warp.jumpBackTo(id),
      copyPoseLink,
    );
  };

  const warp = createFastTravelWarpCoordinator({
    app,
    win,
    nowMs,
    swoopDurationMs,
    isStopped: () => stopped,
    isReducedMotion,
    readOriginPose,
    getSampler: () => cachedSampler ?? (() => 0),
    getArrivalProfile: () => arrivalProfile,
    getHistory: () => history,
    setHistory: (next) => {
      history = next;
    },
    getLastArrivalLabel: () => lastArrivalLabel,
    setLastArrivalLabel: (label) => {
      lastArrivalLabel = label;
    },
    setLastViewPose: (pose) => {
      lastViewPose = pose;
    },
    renderHistory,
    setOpen,
    setStatus,
    getProgressEls: () => ({
      progressEl: dom.progressEl,
      progressTextEl: dom.progressTextEl,
      importInput: dom.importInput,
    }),
  });

  const renderCurated = (): void => {
    renderCuratedDestinationsSection(
      doc,
      dom.curatedSectionEl,
      dom.curatedHeadingEl,
      dom.curatedGrid,
      app?.spec,
      curatedDestinations,
      category,
      searchQuery,
      arrivalProfile,
      (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
    );
  };

  const renderLive = (): void => {
    renderLiveDestinationsSection(
      doc,
      dom.liveSectionEl,
      dom.liveGrid,
      getLiveDestinations(),
      arrivalProfile,
      (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
    );
  };

  const renderStrips = (): void => {
    renderStripShortcutsSection(
      doc,
      dom.stripSectionEl,
      dom.stripGrid,
      stripShortcuts,
      axisVistaShortcut,
      (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
    );
  };

  const renderNearby = (): void => {
    renderScenicDestinationsSection(
      doc,
      dom.scenicGrid,
      dom.filterCountEl,
      destinations,
      curatedDestinations.length,
      category,
      searchQuery,
      (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
    );
  };

  const renderBookmarks = (): void => {
    renderBookmarksSection(
      doc,
      dom.bookmarkList,
      bookmarks,
      app,
      win,
      opts.copyText,
      (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
      deleteBookmark,
      setStatus,
    );
  };

  const setArrivalProfile = (profile: ArrivalProfileId): void => {
    if (stopped) return;
    arrivalProfile = profile;
    for (const [id, btn] of dom.arrivalButtons) {
      btn.setAttribute('aria-pressed', id === arrivalProfile ? 'true' : 'false');
    }
    setStatus(`Arrival altitude set to ${getArrivalProfile(profile).label}.`);
  };

  const recomputeCuratedAndRender = (): void => {
    const spec = app?.spec;
    if (spec) {
      const origin = readOriginPose().pos;
      const sampler = cachedSampler ?? (() => 0);
      curatedDestinations =
        category === 'all' && !searchQuery.trim()
          ? buildGeneratorCuratedDestinations(spec, origin, sampler)
          : filterCuratedCatalogDestinations(spec, origin, sampler, category, searchQuery);
    }
    renderCurated();
    renderNearby();
  };

  const setCategory = (next: FastTravelCategoryId): void => {
    if (stopped) return;
    category = next;
    for (const [id, btn] of dom.categoryButtons) {
      btn.setAttribute('aria-pressed', id === category ? 'true' : 'false');
    }
    recomputeCuratedAndRender();
  };

  const setSearchQuery = (next: string): void => {
    if (stopped) return;
    searchQuery = next;
    if (dom.searchInputEl && dom.searchInputEl.value !== next) {
      dom.searchInputEl.value = next;
    }
    if (dom.clearSearchBtn) {
      dom.clearSearchBtn.disabled = next.trim().length === 0;
    }
    recomputeCuratedAndRender();
  };

  const refreshDestinations = async (): Promise<readonly ScenicDestination[]> => {
    if (stopped || !app?.spec) return [];
    const spec = app.spec;
    const origin = readOriginPose().pos;
    const sampler = await resolveHeightSampler(spec);
    if (stopped) return [];
    destinations = scanScenicDestinations(spec, origin, sampler);
    curatedDestinations =
      category === 'all' && !searchQuery.trim()
        ? buildGeneratorCuratedDestinations(spec, origin, sampler)
        : filterCuratedCatalogDestinations(spec, origin, sampler, category, searchQuery);
    stripShortcuts = buildOneillLandStripShortcuts(spec, origin, sampler);
    axisVistaShortcut = buildOneillAxisVistaShortcut(spec, origin, sampler);
    renderStrips();
    renderCurated();
    renderNearby();
    setStatus(
      `Found ${destinations.length} scenic waypoints & ${curatedDestinations.length} curated stops (${formatDistanceM(destinations[0]?.distanceM ?? 0)} nearest).`,
    );
    return destinations;
  };

  const saveCurrentBookmark = (rawName?: string): FastTravelBookmark | null => {
    if (stopped || !app?.spec) return null;
    const key = ringBookmarkKey(app.spec);
    const pose = readOriginPose();
    bookmarks = addFastTravelBookmark(
      bookmarks,
      key,
      rawName ?? dom.nameInput?.value ?? '',
      pose,
      app.spec.circumferenceM,
      nowMs(),
    );
    saveFastTravelBookmarks(storage, key, bookmarks);
    if (dom.nameInput) dom.nameInput.value = '';
    renderBookmarks();
    const created = bookmarks[0] ?? null;
    if (created) setStatus(`Saved bookmark "${created.name}".`);
    return created;
  };

  function deleteBookmark(id: string): void {
    if (stopped || !app?.spec) return;
    const key = ringBookmarkKey(app.spec);
    bookmarks = removeFastTravelBookmark(bookmarks, id);
    saveFastTravelBookmarks(storage, key, bookmarks);
    renderBookmarks();
    setStatus('Bookmark deleted.');
  }

  const events = attachFastTravelEvents({
    app,
    doc,
    win,
    isStopped: () => stopped,
    isOpen: () => open,
    setOpen,
    getDialogEl: () => dom.dialogEl,
    onDialogClosedByNative: () => {
      closedByNativeEvent = true;
      open = false;
      dom.pillBtn?.setAttribute('aria-expanded', 'false');
      focusPillIfVisible();
    },
    readOriginPose,
    getSampler: () => cachedSampler ?? (() => 0),
    setLiveBeacon: (dest) => {
      liveShelterBeacon = dest;
    },
    setLiveRelay: (dest) => {
      liveOnlineRelays.set(dest.id, dest);
    },
    renderLive,
    setStatus,
    setLastViewPose: (pose) => {
      lastViewPose = pose;
    },
    onResetRing: () => {
      warp.cancelWarp();
      cachedSamplerKey = '';
      if (!opts.sampleHeightM) cachedSampler = null;
      bookmarks = loadFastTravelBookmarks(storage, ringBookmarkKey(app?.spec));
      destinations = [];
      curatedDestinations = [];
      stripShortcuts = [];
      axisVistaShortcut = null;
      liveShelterBeacon = null;
      liveOnlineRelays.clear();
      history = [];
      lastArrivalLabel = 'Starting Spot';
      renderLive();
      renderStrips();
      renderCurated();
      renderNearby();
      renderHistory();
      renderBookmarks();
      if (open) void refreshDestinations();
    },
  });

  if (doc?.body && typeof doc.createElement === 'function') {
    ensureFastTravelStyles(doc);
    mountFastTravelDom({
      doc,
      refs: dom,
      initialCategory: category,
      initialArrivalProfile: arrivalProfile,
      onToggleOpen: () => setOpen(!open),
      onCancelWarp: () => warp.cancelWarp(),
      onWarpBack: () => {
        warp.warpBack();
      },
      onCopyCoords: () => copyCurrentCoords(),
      onRescan: () => {
        void refreshDestinations();
      },
      onClose: () => setOpen(false),
      onSearchInput: (v) => setSearchQuery(v),
      onClearSearch: () => setSearchQuery(''),
      onSelectCategory: (id) => setCategory(id),
      onSelectArrival: (id) => setArrivalProfile(id),
      onSubmitImport: (raw) => {
        warp.importAndWarp(raw);
      },
      onSubmitBookmark: (name) => {
        saveCurrentBookmark(name);
      },
      onDialogClick: events.onDialogClick,
      onDialogCancel: events.onDialogCancel,
      onDialogClose: events.onDialogClose,
    });
    renderLive();
    renderStrips();
    renderCurated();
    renderNearby();
    renderHistory();
    renderBookmarks();
  }

  return {
    get open() {
      return open;
    },
    get swooping() {
      return warp.isSwooping();
    },
    get arrivalProfile() {
      return arrivalProfile;
    },
    get category() {
      return category;
    },
    get searchQuery() {
      return searchQuery;
    },
    get destinations() {
      return destinations;
    },
    get curatedDestinations() {
      return curatedDestinations;
    },
    get stripShortcuts() {
      return stripShortcuts;
    },
    get axisVistaShortcut() {
      return axisVistaShortcut;
    },
    get liveDestinations() {
      return getLiveDestinations();
    },
    get history() {
      return history;
    },
    get bookmarks() {
      return bookmarks;
    },
    setOpen,
    setArrivalProfile,
    setCategory,
    setSearchQuery,
    refreshDestinations,
    warpTo: (target, label, warpOpts) => warp.warpTo(target, label, warpOpts),
    importAndWarp: (rawInput) => warp.importAndWarp(rawInput),
    warpBack: () => warp.warpBack(),
    jumpBackTo: (id) => warp.jumpBackTo(id),
    cancelWarp: () => warp.cancelWarp(),
    copyCurrentCoords,
    saveCurrentBookmark,
    deleteBookmark,
    stop() {
      if (stopped) return;
      stopped = true;
      warp.cancelWarp();
      events.detach();
      cleanupFastTravelDom(dom, events.onDialogClick, events.onDialogCancel, events.onDialogClose);
      curatedDestinations = [];
      stripShortcuts = [];
      axisVistaShortcut = null;
      liveShelterBeacon = null;
      liveOnlineRelays.clear();
      history = [];
      if (doc) releaseFastTravelStyles(doc);
    },
  };
}
