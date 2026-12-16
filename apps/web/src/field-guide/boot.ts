// Live Naturalist & Astrophysics Field Guide (`?flags=field-guide`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, top-left zero-overlap pill
// (`top: 12px; left: 388px;`), centered `<dialog>`, collision-free `Alt+Shift+3` (`Digit3`),
// capture-phase `Escape`, cross-tab `localStorage` sync, and full idempotent `stop()`.
import type { RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import { createEmptyFieldGuideDomRefs, mountFieldGuideDom } from './boot/dom.ts';
import { attachFieldGuideEvents } from './boot/events.ts';
import {
  copyFieldNoteToClipboard,
  defaultStorage,
  dispatchDocEvent,
  FIELD_GUIDE_CSS,
  readCurrentFieldGuideContext,
  safeCall,
} from './boot/helpers.ts';
import { renderBiomesSection, renderFieldGuideHud, syncFieldGuideTabs } from './boot/render.ts';
import {
  type AttachFieldGuideOptions,
  DEFAULT_SAMPLE_MS,
  type FieldGuideController,
} from './boot/types.ts';
import {
  buildFieldGuideNoteText,
  FIELD_GUIDE_EVENT,
  type FieldGuideContext,
  type FieldGuideMilestoneId,
  type FieldGuideTabId,
  isFieldGuideCleanViewActive,
  loadDiscoveredMilestones,
  normalizeDiscoveredMilestones,
  saveDiscoveredMilestones,
} from './entries.ts';
import {
  hydratePersistedExperienceHighlight,
  hydratePersistedSpecimenHighlight,
} from './experience-entries.ts';
import {
  applyFieldGuideDiscoveryUpdate,
  type FieldGuideLiveHighlight,
} from './live-discoveries.ts';
import {
  createInitialSpeciesEvidenceState,
  recordSpeciesPhotoObservation,
  type SpeciesEvidenceState,
  saveSpeciesEvidenceStore,
  syncSpeciesEvidenceRingContext,
  updateSpeciesEcologyContext,
} from './species-evidence.ts';

export { type AttachFieldGuideOptions, FIELD_GUIDE_CSS, type FieldGuideController };

/**
 * Attaches the `?flags=field-guide` naturalist & astrophysics field guide controller.
 */
export function attachFieldGuide(
  app: App,
  opts: AttachFieldGuideOptions = {},
): FieldGuideController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage(win);
  const sampleMs =
    typeof opts.sampleMs === 'number' && Number.isFinite(opts.sampleMs) && opts.sampleMs >= 0
      ? opts.sampleMs
      : DEFAULT_SAMPLE_MS;
  const shouldMount = opts.mountHud !== false && doc != null;

  let stopped = false;
  let open = false;
  let activeTab: FieldGuideTabId = 'here';
  let biomeQuery = '';
  let stormSeverity = 'calm';
  let timer: ReturnType<typeof setInterval> | undefined;
  const nowMs = typeof opts.nowMs === 'function' ? opts.nowMs : () => Date.now();
  let discovered: FieldGuideMilestoneId[] = loadDiscoveredMilestones(storage);
  let liveDiscoveries: FieldGuideLiveHighlight[] = [];
  let speciesState: SpeciesEvidenceState = createInitialSpeciesEvidenceState(
    app.spec,
    opts.ringKey,
    storage,
  );
  const hydratePersistedWave40Discoveries = (): void => {
    const activeKey = speciesState.ringIdentity?.ringKey ?? opts.ringKey ?? null;
    const expUpdate = hydratePersistedExperienceHighlight(storage, activeKey);
    if (expUpdate) {
      liveDiscoveries = applyFieldGuideDiscoveryUpdate(liveDiscoveries, expUpdate);
    }
    const specUpdate = hydratePersistedSpecimenHighlight(storage, activeKey);
    if (specUpdate) {
      liveDiscoveries = applyFieldGuideDiscoveryUpdate(liveDiscoveries, specUpdate);
    }
  };
  hydratePersistedWave40Discoveries();
  let lastNearbyActiveSpecies: { speciesId: number; speciesName?: string }[] = [];
  const seenLiveEvents = new WeakSet<Event>();
  const refs = createEmptyFieldGuideDomRefs();

  let latest: FieldGuideContext = readCurrentFieldGuideContext(app, opts, stormSeverity);

  const mergeDiscoveries = (incoming: readonly FieldGuideMilestoneId[]): boolean => {
    const prevCount = discovered.length;
    const merged = normalizeDiscoveredMilestones([...discovered, ...incoming]);
    if (merged.length !== prevCount) {
      discovered = merged;
      saveDiscoveredMilestones(storage, discovered);
      return true;
    }
    return false;
  };

  const selectSpecies = (speciesKey: string): void => {
    if (stopped || !speciesKey) return;
    speciesState = { ...speciesState, selectedSpeciesKey: speciesKey };
    render();
  };

  const persistSpeciesState = (next: SpeciesEvidenceState): void => {
    if (next === speciesState) return;
    speciesState = next;
    saveSpeciesEvidenceStore(storage, speciesState.store);
  };

  const render = (): void => {
    renderFieldGuideHud({
      stopped,
      open,
      activeTab,
      doc,
      win,
      refs,
      latest,
      discovered,
      liveDiscoveries,
      speciesState,
      biomeQuery,
      selectSpecies,
    });
  };

  const setTab = (next: FieldGuideTabId): void => {
    if (stopped) return;
    activeTab = next === 'biomes' || next === 'habitat' || next === 'species' ? next : 'here';
    syncFieldGuideTabs(refs, activeTab);
  };

  const setBiomeSearch = (query: string): void => {
    if (stopped) return;
    biomeQuery = typeof query === 'string' ? query : '';
    renderBiomesSection(doc, refs, latest, biomeQuery);
  };

  const getFieldNoteText = (): string =>
    buildFieldGuideNoteText(latest, discovered, liveDiscoveries);

  const copyFieldNote = async (): Promise<boolean> => {
    if (stopped) return false;
    return copyFieldNoteToClipboard(
      getFieldNoteText(),
      latest.ringName,
      opts,
      win,
      doc,
      () => stopped,
      () => refs.copyStatusEl,
    );
  };

  const sampleNow = (): FieldGuideContext => {
    if (stopped) return latest;
    latest = readCurrentFieldGuideContext(app, opts, stormSeverity);
    mergeDiscoveries(latest.triggeredMilestones);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
    return latest;
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const target = Boolean(next);
    if (target === open) return;
    open = target;
    const dialogEl = refs.dialogEl;
    if (dialogEl) {
      if (open) {
        dialogEl.setAttribute('aria-modal', 'true');
        try {
          if (typeof dialogEl.showModal === 'function') {
            if (!dialogEl.open) dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        } catch {
          dialogEl.setAttribute('open', '');
        }
      } else {
        dialogEl.removeAttribute('aria-modal');
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute('open');
          }
        } catch {
          dialogEl.removeAttribute('open');
        }
        if (!isFieldGuideCleanViewActive(doc)) {
          refs.pillBtn?.focus?.();
        }
      }
    }
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const toggleOpen = (): boolean => {
    setOpen(!open);
    return open;
  };

  const resetDiscoveries = (): void => {
    if (stopped) return;
    discovered = [];
    saveDiscoveredMilestones(storage, discovered);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const onDialogClose = (): void => {
    refs.dialogEl?.removeAttribute('aria-modal');
    if (stopped || !open) return;
    open = false;
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
    if (!isFieldGuideCleanViewActive(doc)) {
      refs.pillBtn?.focus?.();
    }
  };

  let unmountDom: (() => void) | null = null;
  if (shouldMount && doc && typeof doc.createElement === 'function') {
    unmountDom = mountFieldGuideDom(doc, win, opts, refs, {
      isStopped: () => stopped,
      getActiveTab: () => activeTab,
      toggleOpen,
      setOpen,
      setTab,
      setBiomeSearch,
      copyFieldNote,
      getFieldNoteText,
      resetDiscoveries,
      onDialogClose,
    });
  }

  const unmountEvents = attachFieldGuideEvents({
    app,
    doc,
    win,
    storage,
    opts,
    nowMs,
    seenLiveEvents,
    isStopped: () => stopped,
    isOpen: () => open,
    getDialogEl: () => refs.dialogEl,
    getLatest: () => latest,
    getDiscovered: () => discovered,
    getSpeciesState: () => speciesState,
    setSpeciesStateRaw: (next) => {
      speciesState = next;
    },
    persistSpeciesState,
    setDiscovered: (next) => {
      discovered = next;
    },
    hydratePersistedWave40Discoveries,
    getLastNearbyActiveSpecies: () => lastNearbyActiveSpecies,
    setLastNearbyActiveSpecies: (next) => {
      lastNearbyActiveSpecies = next;
    },
    appendLiveDiscovery: (parsed) => {
      liveDiscoveries = applyFieldGuideDiscoveryUpdate(liveDiscoveries, parsed);
    },
    getLiveDiscoveries: () => liveDiscoveries,
    setStormSeverity: (next) => {
      stormSeverity = next;
    },
    setOpen,
    toggleOpen,
    sampleNow,
    render,
  });

  const offRing = app.onRingChange?.(() => {
    if (!stopped) {
      liveDiscoveries = [];
      lastNearbyActiveSpecies = [];
      speciesState = syncSpeciesEvidenceRingContext(speciesState, app.spec, opts.ringKey);
      hydratePersistedWave40Discoveries();
      sampleNow();
    }
  });

  mergeDiscoveries(latest.triggeredMilestones);
  render();
  dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  if (opts.startOpen) setOpen(true);

  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped) sampleNow();
    }, sampleMs);
  }

  return {
    get open(): boolean {
      return open && !stopped;
    },
    setOpen,
    toggleOpen,
    getTab: () => activeTab,
    setTab,
    getBiomeSearch: () => biomeQuery,
    setBiomeSearch,
    getFieldNoteText,
    copyFieldNote,
    sampleNow,
    getContext: () => latest,
    getLiveDiscoveries: () => [...liveDiscoveries],
    getDiscovered: () => [...discovered],
    getSpeciesEvidenceState: () => speciesState,
    selectSpecies,
    recordSpeciesPhoto(photoOpts) {
      const spec = app.spec;
      const rk = speciesState.ringIdentity?.ringKey;
      const live = app.readLiveView?.();
      const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
      const look = live?.look ?? ([0, 0] as const);
      if (!spec || !rk) {
        return {
          state: speciesState,
          recorded: false,
          attributedSpeciesKey: null,
          reason: 'wrong-ring',
        };
      }
      const res = recordSpeciesPhotoObservation(speciesState, {
        photoId: photoOpts.photoId,
        camera: {
          ringKey: rk,
          pos,
          look: { yaw: look[0], pitch: look[1] },
          circumferenceM: spec.circumferenceM,
          fovDeg: photoOpts.fovDeg,
          aspect: photoOpts.aspect,
          sampleGroundH: opts.readGroundH
            ? (ts0, s, u) => opts.readGroundH?.({ ts0, s, u, h: pos.h })
            : undefined,
        },
        candidates: photoOpts.candidates,
        sector: photoOpts.sector ?? latest.ringName,
        timeS: photoOpts.timeS ?? 0,
        thumbnailUrl: photoOpts.thumbnailUrl,
        tsMs: nowMs(),
      });
      if (res.recorded) {
        persistSpeciesState(res.state);
        render();
      }
      return res;
    },
    updateSpeciesEcology(ecoOpts) {
      persistSpeciesState(updateSpeciesEcologyContext(speciesState, ecoOpts));
      render();
      return speciesState;
    },
    resetDiscoveries,
    stop(): void {
      if (stopped) return;
      stopped = true;
      open = false;
      biomeQuery = '';
      liveDiscoveries = [];
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      safeCall(offRing);
      unmountEvents();
      safeCall(unmountDom);
      unmountDom = null;
      safeCall(() => {
        if (refs.dialogEl?.open && typeof refs.dialogEl.close === 'function') refs.dialogEl.close();
      });
      safeCall(() => refs.aiTranslateHandle?.dispose());
      refs.aiTranslateHandle = null;
      safeCall(() => refs.dialogEl?.remove?.());
      safeCall(() => refs.hostEl?.remove?.());
      refs.dialogEl = refs.hostEl = refs.pillBtn = refs.subEl = refs.copyStatusEl = null;
      refs.bannerClassEl = refs.bannerGenEl = refs.bannerStripEl = null;
      refs.tabButtons.clear();
      refs.tabPanels.clear();
      refs.liveDiscoveriesTitleEl =
        refs.liveDiscoveriesListEl =
        refs.liveListEl =
        refs.allListEl =
          null;
      refs.checklistTitleEl = refs.milestonesEl = refs.biomeSearchInput = refs.biomeClearBtn = null;
      refs.biomeCountEl =
        refs.biomeEmptyEl =
        refs.activeBiomeTitleEl =
        refs.allBiomesTitleEl =
          null;
      refs.biomesActiveEl = refs.biomesAllEl = refs.habitatMetricsEl = refs.habitatRefsEl = null;
      refs.speciesPanelEl = null;
      safeCall(refs.releaseStyle);
      refs.releaseStyle = null;
    },
  };
}
