// Runtime HUD & Bookmark Warp Launcher for `?flags=ring-atlas` (v3, #4173, Refs #2219):
// - Interactive Ring & O'Neill Option B 3+3 Sector-Annotated Strip Map with safe walk/fly teleport
// - Landmark Search & Category Filter (`All | Peaks | Coasts | Structures | Strips`) + 1-click Copy Pin Link
// - Active Generator & Habitat badges + 1-click Recenter on Explorer & Copy Shareable Coord Link
// - Featured Worlds Gallery (Open Ring, O'Neill Option A & B, Deep Cylinder, Living Explore, Shared /w/)
// - Personal Waypoint Bookmarks (`localStorage` `arcward.atlas.v1`, cross-tab sync, Copy URL,
//   Delete, validated JSON Export/Import, bounded to 50 entries)
// - Accessible WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant `<dialog>` toggled
//   via collision-free `Alt+Shift+Z`, capture-phase `Escape`, Clean View safe, idempotent `stop()`.
import { fromAbsS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import { installSpaPopstateSync, navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import { buildAtlasDom } from './boot/dom.ts';
import { bindAtlasEvents } from './boot/events.ts';
import { renderAtlasMap } from './boot/map-render.ts';
import {
  renderAtlasBookmarks,
  renderAtlasFeatured,
  renderAtlasHeaderBadges,
  renderAtlasLandmarks,
} from './boot/panels.ts';
import { ATLAS_CSS, acquireStyle } from './boot/styles.ts';
import type {
  AtlasDomRefs,
  AtlasTargetCoord,
  AttachRingAtlasOptions,
  RingAtlasController,
} from './boot/types.ts';
import {
  activeCircM,
  activeWidthM,
  copyAtlasText,
  dispatchDocEvent,
  emptyAtlasRefs,
  readExplorerPose,
  safeCall,
} from './boot/utils.ts';
import { type AtlasJourneyController, attachAtlasJourneySection } from './journey-ui.ts';
import {
  type AtlasLandmarkEntry,
  type AtlasLandmarkFilter,
  type AtlasPathKind,
  type AtlasTeleportResult,
  type BookmarkImportResult,
  buildAtlasLandmarks,
  buildAtlasPinShareUrl,
  buildCurrentCoordShareUrl,
  describeAtlasStrips,
  detectAtlasPathKind,
  exportBookmarksJson,
  filterAtlasLandmarks,
  importBookmarksJson,
  isAtlasCleanView,
  isAtlasCoordinateOnWindowStrip,
  isSafeRelativeAtlasUrl,
  RING_ATLAS_MAX_BOOKMARKS,
  RING_ATLAS_STATUS_EVENT,
  type RingAtlasBookmark,
  type RingAtlasStatus,
  readStoredBookmarks,
  resolveAtlasGeneratorId,
  resolveAtlasHabitatBadge,
  resolveRingAtlasOrigin,
  resolveSafeAtlasTeleport,
  sanitizeBookmark,
  sanitizeRingSlug,
  writeStoredBookmarks,
} from './types.ts';

export type { AttachRingAtlasOptions, RingAtlasController };
export { ATLAS_CSS };

/**
 * Attaches the Arcward World Atlas & Bookmark Warp Launcher (`?flags=ring-atlas`) to `app`.
 */
export function attachRingAtlas(app: App, opts: AttachRingAtlasOptions = {}): RingAtlasController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  const resolvePathname = (): string =>
    typeof opts.pathname === 'string'
      ? opts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';

  const resolveOrigin = (): string => {
    if (typeof opts.origin === 'string') return resolveRingAtlasOrigin(opts.origin);
    try {
      return resolveRingAtlasOrigin(win?.location?.origin);
    } catch {
      return '';
    }
  };

  const navigate = (url: string): void => {
    if (!isSafeRelativeAtlasUrl(url)) return;
    if (typeof opts.navigate === 'function') {
      try {
        opts.navigate(url);
      } catch {
        // Isolate caller-supplied navigation hook errors.
      }
      return;
    }
    navigateRingUrl(url, { app, win });
  };

  const copyText = (text: string): Promise<boolean> => copyAtlasText(doc, opts.copyText, text);

  let stopped = false;
  let dialogOpen = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let ringKey = sanitizeRingSlug(activeSpec?.name, 'amber-hollow');
  let pathKind: AtlasPathKind = detectAtlasPathKind(resolvePathname());
  let bookmarks: RingAtlasBookmark[] = readStoredBookmarks(opts.storage);
  let seq = 1;
  let selectedTarget: AtlasTargetCoord | null = null;
  let landmarkFilter: AtlasLandmarkFilter = 'all';
  let landmarkQuery = '';

  let refs: AtlasDomRefs = emptyAtlasRefs();
  let journeyCtrl: AtlasJourneyController | null = null;
  let releaseStyle: (() => void) | null = null;

  const getStatus = (): RingAtlasStatus => ({
    active: !stopped,
    open: dialogOpen && !stopped,
    ringKey,
    pathKind,
    bookmarkCount: bookmarks.length,
    generatorId: resolveAtlasGeneratorId(activeSpec),
    habitatBadge: resolveAtlasHabitatBadge(activeSpec),
  });

  const emitStatus = (): void => {
    if (stopped) return;
    dispatchDocEvent(doc, RING_ATLAS_STATUS_EVENT, getStatus());
  };

  const setNotice = (msg: string): void => {
    if (refs.statusLineEl) refs.statusLineEl.textContent = msg;
  };

  const renderMap = (): void => {
    renderAtlasMap({
      doc,
      spec: activeSpec,
      pose: readExplorerPose(app, activeSpec),
      landmarkFilter,
      landmarkQuery,
      selectedTarget,
      journeyCtrl,
      refs,
    });
  };

  const getLandmarks = (): AtlasLandmarkEntry[] =>
    filterAtlasLandmarks(buildAtlasLandmarks(activeSpec), landmarkFilter, landmarkQuery);

  const getCurrentCoordShareUrl = (): string => {
    const pose = readExplorerPose(app, activeSpec);
    return buildCurrentCoordShareUrl(
      {
        ringKey,
        pathKind,
        s: pose.s,
        u: pose.u,
        h: pose.h,
        yaw: pose.yaw,
        pitch: pose.pitch,
        spec: activeSpec,
      },
      resolveOrigin(),
    );
  };

  const teleportToCoord = (targetS: number, targetU: number): AtlasTeleportResult => {
    const pose = readExplorerPose(app, activeSpec);
    const res = resolveSafeAtlasTeleport(activeSpec, targetS, targetU, pose.mode);
    selectedTarget = { s: res.s, u: res.u };
    const circ = activeCircM(activeSpec);
    if (app.sim && typeof app.sim.send === 'function') {
      try {
        const destPos = fromAbsS(res.s, circ, res.u, res.h);
        app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: destPos,
          look: [pose.yaw, pose.pitch],
        });
      } catch {
        // Isolate sim worker errors cleanly.
      }
    }
    try {
      opts.onTeleport?.(res);
    } catch {
      // Isolate caller-supplied teleport observer errors.
    }
    renderMap();
    setNotice(res.reason);
    return res;
  };

  const recenterOnExplorer = (): void => {
    if (stopped) return;
    selectedTarget = null;
    renderMap();
    const pose = readExplorerPose(app, activeSpec);
    const onWin = isAtlasCoordinateOnWindowStrip(activeSpec, pose.s);
    const stripLabel =
      describeAtlasStrips(activeSpec).length >= 2
        ? onWin
          ? ' (60° Window Strip)'
          : ' (Land Strip)'
        : '';
    setNotice(
      `Recentered on explorer at s ${Math.round(pose.s)} m · u ${Math.round(pose.u)} m · h ${Math.round(pose.h)} m${stripLabel}.`,
    );
  };

  const copyPinLink = async (pin?: {
    readonly s: number;
    readonly u: number;
    readonly h?: number;
    readonly label?: string;
  }): Promise<string | null> => {
    if (stopped) return null;
    const pose = readExplorerPose(app, activeSpec);
    const target = pin ?? selectedTarget ?? { s: pose.s, u: pose.u, h: pose.h };
    const url = buildAtlasPinShareUrl(target, ringKey, pathKind, activeSpec, resolveOrigin());
    const ok = await copyText(url);
    const labelText = pin?.label ?? selectedTarget?.label;
    setNotice(
      ok
        ? labelText
          ? `Copied pin link for "${labelText}".`
          : 'Copied pin link to clipboard.'
        : url,
    );
    return ok ? url : null;
  };

  const renderLandmarks = (): void => {
    renderAtlasLandmarks({
      doc,
      spec: activeSpec,
      landmarkFilter,
      landmarkQuery,
      refs,
      onWarpLandmark: (lm) => {
        selectedTarget = { s: lm.s, u: lm.u, h: lm.h, label: lm.title };
        teleportToCoord(lm.s, lm.u);
      },
      onCopyPinLink: (lm) => {
        void copyPinLink({ s: lm.s, u: lm.u, h: lm.h, label: lm.title });
      },
      onPlanLandmark: (lm) => {
        selectedTarget = { s: lm.s, u: lm.u, h: lm.h, label: lm.title };
        void journeyCtrl?.setDestination(`atlas:${lm.id}`);
      },
    });
  };

  const setLandmarkFilter = (next: AtlasLandmarkFilter): void => {
    if (stopped) return;
    landmarkFilter = next;
    renderLandmarks();
    renderMap();
  };

  const setLandmarkQuery = (next: string): void => {
    if (stopped) return;
    landmarkQuery = typeof next === 'string' ? next : '';
    if (refs.landmarkSearchEl && refs.landmarkSearchEl.value !== landmarkQuery) {
      refs.landmarkSearchEl.value = landmarkQuery;
    }
    renderLandmarks();
    renderMap();
  };

  const renderFeatured = (): void => {
    renderAtlasFeatured({ doc, ringKey, refs, navigate, resolveOrigin, copyText, setNotice });
  };

  let deleteBookmark = (_id: string): boolean => false;

  const renderBookmarks = (): void => {
    renderAtlasBookmarks({
      doc,
      win,
      bookmarks,
      refs,
      journeyCtrl,
      navigate,
      resolveOrigin,
      copyText,
      setNotice,
      onPlanBookmark: (target, bookmarkId) => {
        selectedTarget = target;
        void journeyCtrl?.setDestination(`bookmark:${bookmarkId}`);
      },
      onDeleteBookmark: (bookmarkId) => {
        deleteBookmark(bookmarkId);
      },
    });
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const want = Boolean(next);
    if (want === dialogOpen) return;
    dialogOpen = want;
    if (refs.triggerBtn) refs.triggerBtn.setAttribute('aria-expanded', String(dialogOpen));
    const dialogEl = refs.dialogEl;
    if (dialogEl) {
      if (dialogOpen) {
        renderAtlasHeaderBadges(activeSpec, refs);
        journeyCtrl?.refreshCandidates();
        renderLandmarks();
        renderMap();
        safeCall(() => app.exitPointerLock?.());
        try {
          if (typeof dialogEl.showModal === 'function' && !dialogEl.open) {
            dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        } catch {
          dialogEl.setAttribute('open', '');
        }
      } else {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute('open');
          }
        } catch {
          dialogEl.removeAttribute('open');
        }
        if (!isAtlasCleanView(doc) && refs.triggerBtn && refs.triggerBtn.isConnected !== false) {
          safeCall(() => refs.triggerBtn?.focus?.());
        }
      }
    }
    emitStatus();
  };

  const toggleOpen = (): boolean => {
    setOpen(!dialogOpen);
    return dialogOpen;
  };

  const saveCurrentBookmark = (label?: string): RingAtlasBookmark | null => {
    if (stopped) return null;
    const pose = readExplorerPose(app, activeSpec);
    const clean = sanitizeBookmark({
      id: `bm-${now().toString(36)}-${seq++}`,
      ringKey,
      pathKind,
      s: pose.s,
      u: pose.u,
      h: pose.h,
      yaw: pose.yaw,
      pitch: pose.pitch,
      label: label ?? refs.labelInputEl?.value ?? '',
      createdAt: now(),
    });
    if (!clean) return null;
    bookmarks = [clean, ...bookmarks].slice(0, RING_ATLAS_MAX_BOOKMARKS);
    writeStoredBookmarks(bookmarks, opts.storage);
    if (refs.labelInputEl) refs.labelInputEl.value = '';
    renderBookmarks();
    setNotice(`Saved bookmark "${clean.label}".`);
    emitStatus();
    return clean;
  };

  deleteBookmark = (id: string): boolean => {
    if (stopped) return false;
    const prevLen = bookmarks.length;
    bookmarks = bookmarks.filter((b) => b.id !== id);
    if (bookmarks.length === prevLen) return false;
    writeStoredBookmarks(bookmarks, opts.storage);
    renderBookmarks();
    setNotice('Bookmark removed.');
    emitStatus();
    return true;
  };

  const exportJson = (): string => exportBookmarksJson(bookmarks);

  const importJson = (rawJson: string): BookmarkImportResult => {
    const res = importBookmarksJson(rawJson, bookmarks);
    if (res.ok) {
      bookmarks = res.bookmarks;
      writeStoredBookmarks(bookmarks, opts.storage);
      renderBookmarks();
      setNotice(`Imported ${res.added} bookmark${res.added === 1 ? '' : 's'}.`);
      emitStatus();
    } else {
      setNotice(res.error);
    }
    return res;
  };

  const shouldMountHud =
    opts.mountHud !== false && doc !== null && typeof doc.createElement === 'function';
  const shouldMountTrigger = shouldMountHud && opts.mountTrigger !== false;
  if (shouldMountHud && doc) {
    releaseStyle = acquireStyle(doc);
    const built = buildAtlasDom(doc, {
      shouldMountTrigger,
      onToggleOpen: () => {
        toggleOpen();
      },
      onClose: () => setOpen(false),
      onMapClickFrac: (rx, ry) => {
        if (stopped || !refs.mapSvgEl) return;
        teleportToCoord(rx * activeCircM(activeSpec), (0.5 - ry) * activeWidthM(activeSpec));
      },
      onRecenter: () => recenterOnExplorer(),
      onCopyCoordLink: () => {
        const shareUrl = getCurrentCoordShareUrl();
        void copyText(shareUrl).then((ok) =>
          setNotice(ok ? 'Copied shareable coordinate link.' : shareUrl),
        );
      },
      onCopySelectedPinLink: () => {
        void copyPinLink();
      },
      onFilterChange: setLandmarkFilter,
      onQueryInput: setLandmarkQuery,
      onSaveBookmark: () => {
        saveCurrentBookmark();
      },
      onExportJson: () => {
        const payload = exportJson();
        if (refs.jsonAreaEl) refs.jsonAreaEl.value = payload;
        void copyText(payload).then((ok) =>
          setNotice(ok ? 'Exported & copied bookmarks JSON.' : 'Exported bookmarks JSON below.'),
        );
      },
      onImportJson: (raw) => {
        importJson(raw);
      },
    });
    refs = built.refs;

    journeyCtrl = attachAtlasJourneySection({
      doc,
      app,
      storage: opts.storage,
      isOpen: () => dialogOpen && !stopped,
      getSpec: () => activeSpec,
      getAddress: () =>
        app.address ?? { ring: ringKey, overrides: {}, flags: [...(app.flags ?? [])] },
      getRingKey: () => ringKey,
      getPathKind: () => pathKind,
      getBookmarks: () => bookmarks,
      getPose: () => {
        const p = readExplorerPose(app, activeSpec);
        return { pos: fromAbsS(p.s, activeCircM(activeSpec), p.u, p.h), mode: p.mode };
      },
      getSelectedTarget: () => selectedTarget,
      setTargetMarker: (t) => {
        selectedTarget = t;
      },
      renderMap,
      setNotice,
      copyText,
      getAvailabilityOverride: opts.journeyAvailability,
      envFactory: opts.journeyEnvFactory,
      yieldStep: opts.journeyYieldStep,
    });
    built.mountSections(journeyCtrl.element);

    const mountTarget = doc.body ?? doc.documentElement;
    if (refs.triggerBtn) mountTarget?.appendChild(refs.triggerBtn);
    if (refs.dialogEl) mountTarget?.appendChild(refs.dialogEl);
    renderAtlasHeaderBadges(activeSpec, refs);
    renderLandmarks();
    renderMap();
    renderFeatured();
    renderBookmarks();
  }

  const unbindEvents = bindAtlasEvents({
    doc,
    win,
    storageOption: opts.storage,
    getRefs: () => refs,
    isStopped: () => stopped,
    isOpen: () => dialogOpen,
    setOpen,
    toggleOpen,
    onExternalClose: () => {
      dialogOpen = false;
      emitStatus();
    },
    onStorageSync: () => {
      bookmarks = readStoredBookmarks(opts.storage);
      renderBookmarks();
      emitStatus();
    },
  });

  const offPopstate = installSpaPopstateSync(app, win);
  let offRing: (() => void) | undefined;
  try {
    offRing = app.onRingChange?.((next) => {
      if (stopped) return;
      activeSpec = next?.spec ?? activeSpec;
      ringKey = sanitizeRingSlug(next?.spec?.name, ringKey);
      pathKind = detectAtlasPathKind(resolvePathname());
      selectedTarget = null;
      journeyCtrl?.onRingSwitched();
      renderAtlasHeaderBadges(activeSpec, refs);
      renderLandmarks();
      renderMap();
      renderFeatured();
      emitStatus();
    });
  } catch {
    offRing = undefined;
  }

  emitStatus();

  return {
    get open(): boolean {
      return dialogOpen && !stopped;
    },
    get journey(): AtlasJourneyController | null {
      return journeyCtrl;
    },
    setOpen,
    toggleOpen,
    getBookmarks: () => [...bookmarks],
    saveCurrentBookmark,
    deleteBookmark,
    teleportToCoord,
    recenterOnExplorer,
    getCurrentCoordShareUrl,
    getLandmarks,
    setLandmarkFilter,
    setLandmarkQuery,
    copyPinLink,
    exportJson,
    importJson,
    status: getStatus,
    stop(): void {
      if (stopped) return;
      stopped = true;
      const dialogEl = refs.dialogEl;
      if (dialogOpen && dialogEl) {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) dialogEl.close();
          else dialogEl.removeAttribute('open');
        } catch {
          // Ignore close errors during teardown.
        }
      }
      dialogOpen = false;
      safeCall(offPopstate);
      safeCall(offRing);
      safeCall(unbindEvents);
      safeCall(() => journeyCtrl?.stop());
      safeCall(() => refs.triggerBtn?.remove?.());
      safeCall(() => dialogEl?.remove?.());
      journeyCtrl = null;
      refs = emptyAtlasRefs();
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
