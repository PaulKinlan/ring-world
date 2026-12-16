// Physical World Artifacts UI panel (`?flags=physical-artifacts`, `#194`):
// completely dormant (`el.hidden = true`, zero DOM, zero rAF) until `boot.ts` activates it.
// Orchestrates the projected marker overlay, shared-arrival strip, inspector card, and the
// `<dialog>` composer (`KeyY`); the pieces live in `./panel/`.
import { emptyViewState, type ViewState } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import { type ProjectedMarker, ringCircumferenceM, type ViewPose } from '../waypoints/project.ts';
import {
  type ArtifactArrivalStrip,
  type ArtifactInspectorCard,
  createArtifactArrivalStrip,
  createArtifactInspectorCard,
} from './panel/cards.ts';
import { type ArtifactComposerDialog, createArtifactComposerDialog } from './panel/composer.ts';
import {
  type ArtifactMarkerSlot,
  createArtifactMarkersLayer,
  projectArtifactMarkers,
} from './panel/markers.ts';
import { ARTIFACTS_CSS } from './panel/styles.ts';
import {
  normalizePhysicalArtifactsPanelDetail,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
  type PhysicalArtifactsActionDetail,
  type PhysicalArtifactsCounts,
  type PhysicalArtifactsPanelDetail,
  type UiArtifactItem,
  type UiArtifactKind,
} from './types.ts';

export { ARTIFACTS_CSS } from './panel/styles.ts';

const DEFAULT_COUNTS: PhysicalArtifactsCounts = {
  bottle: 0,
  maxBottle: 32,
  chime: 0,
  maxChime: 32,
};

const panel: Panel = {
  id: 'artifacts',
  area: 'bottom-left',
  order: 55,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();
    const poseScratch = {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    };
    const projScratch: ProjectedMarker = {
      x: 0,
      y: 0,
      distanceM: 0,
      offScreen: false,
      behind: false,
      arrowDeg: 0,
    };

    // Completely dormant until `?flags=physical-artifacts` activates via `PHYSICAL_ARTIFACTS_EVENT`.
    el.hidden = true;

    let active = false;
    let showTrigger = true;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;
    let lastOpenNonce = 0;
    let eventReadView: ((out: ViewState) => boolean) | null = null;

    let artifacts: readonly UiArtifactItem[] = [];
    let counts: PhysicalArtifactsCounts = DEFAULT_COUNTS;
    let audibleChimeId: string | null = null;
    let muted = false;
    let selectedId: string | null = null;

    let slots: ArtifactMarkerSlot[] = [];
    let markersLayer: HTMLDivElement | null = null;
    let barEl: HTMLDivElement | null = null;
    let openBtn: HTMLButtonElement | null = null;
    let badgeEl: HTMLSpanElement | null = null;
    let arrival: ArtifactArrivalStrip | null = null;
    let inspector: ArtifactInspectorCard | null = null;
    let composer: ArtifactComposerDialog | null = null;

    const isDestroyed = (): boolean => destroyed;

    const dispatchAction = (detail: PhysicalArtifactsActionDetail): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, { detail }));
        }
      } catch {
        // Isolate throwing host listeners so artifact controls stay responsive.
      }
    };

    const activeReadView = (): ((out: ViewState) => boolean) | null =>
      api.readViewSnapshot ?? eventReadView;

    const readPose = (): ViewPose | null => {
      const reader = activeReadView();
      let ok = false;
      try {
        ok = Boolean(reader?.(viewScratch));
      } catch {
        ok = false;
      }
      if (!ok) return null;
      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad > 0 ? viewScratch.fovRad : 1.2;
      return poseScratch;
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const hasVisibleUi = (): boolean =>
      Boolean(showTrigger || composer?.isOpen() || arrival?.isVisible() || inspector?.isVisible());

    const syncPanelVisibility = (): void => {
      if (barEl) barEl.hidden = !showTrigger;
      if (openBtn) openBtn.hidden = !showTrigger;
      el.hidden = !active || !hasVisibleUi();
    };

    const syncInspector = (): void => {
      if (!inspector) return;
      let item: UiArtifactItem | null = null;
      if (selectedId) {
        item = artifacts.find((a) => a.id === selectedId) ?? null;
        if (!item) selectedId = null;
      }
      inspector.render(item, audibleChimeId, muted);
      syncPanelVisibility();
    };

    const openComposer = (initialKind?: UiArtifactKind): void => {
      if (!active || destroyed) return;
      composer?.open(initialKind);
    };

    const closeComposer = (): void => {
      composer?.close();
    };

    const projectMarkers = (): void => {
      if (!mountedDom || !active || !win) return;
      const radiusM = state.ring.radiusM;
      projectArtifactMarkers({
        slots,
        artifacts,
        audibleChimeId,
        pose: readPose(),
        radiusM,
        circumferenceM: ringCircumferenceM(radiusM, state.ring.circumferenceM),
        widthPx: win.innerWidth || doc.documentElement.clientWidth || 1,
        heightPx: win.innerHeight || doc.documentElement.clientHeight || 1,
        projScratch,
      });
    };

    const frame = (): void => {
      rafId = 0;
      if (destroyed || !active || artifacts.length === 0) return;
      projectMarkers();
      if (!destroyed && active && win && artifacts.length > 0 && activeReadView()) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || artifacts.length === 0 || !activeReadView()) {
        stopLoop();
        return;
      }
      if (rafId === 0 && win) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const ensureDom = (): void => {
      if (mountedDom) return;
      mountedDom = true;

      const frag = doc.createDocumentFragment();
      frag.append(h('style', {}, ARTIFACTS_CSS));

      const markers = createArtifactMarkersLayer({
        doc,
        isDestroyed,
        onMarkerClick: (artifactId) => {
          selectedId = selectedId === artifactId ? null : artifactId;
          syncInspector();
        },
      });
      markersLayer = markers.layer;
      slots = markers.slots;

      badgeEl = h('span', { class: 'aw-artifact-badge' }, '0');
      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-artifact-open-btn',
          'aria-keyshortcuts': 'y',
          title: 'Drop a river bottle or hang a wind chime (Y)',
        },
        h('span', {}, 'Artifacts'),
        badgeEl,
        h('kbd', { class: 'aw-artifact-kbd', 'aria-hidden': 'true' }, 'Y'),
      );
      openBtn.addEventListener('click', () => {
        if (!destroyed) openComposer();
      });
      barEl = h('div', { class: 'aw-artifact-bar' }, openBtn);

      arrival = createArtifactArrivalStrip({
        onDismiss: () => dispatchAction({ type: 'dismiss-arrival' }),
      });

      inspector = createArtifactInspectorCard({
        isDestroyed,
        onClose: () => {
          selectedId = null;
          syncInspector();
          openBtn?.focus();
        },
        onTrack: () => {
          if (!selectedId) return;
          dispatchAction({ type: 'track-waypoint', id: selectedId });
        },
        onCopy: () => {
          if (!selectedId) return;
          dispatchAction({ type: 'copy-permalink', id: selectedId });
        },
        onRemove: () => {
          if (!selectedId) return;
          const id = selectedId;
          selectedId = null;
          syncInspector();
          dispatchAction({ type: 'remove', id });
        },
      });

      composer = createArtifactComposerDialog({
        doc,
        isDestroyed,
        getCounts: () => counts,
        getFallbackFocus: () => openBtn,
        dispatchAction,
        toast,
        onWillOpen: () => {
          el.hidden = false;
        },
        releaseInput: () => {
          api.releaseGameInput?.();
          api.exitPointerLock?.();
        },
        onVisibilityChange: syncPanelVisibility,
      });

      frag.append(barEl, arrival.root, inspector.root, composer.dialogEl);
      el.append(frag);
      const layerHost = el.closest('.aw-ui') ?? doc.body;
      layerHost.append(markersLayer);
      composer.sync();
    };

    const applyDetail = (detail: PhysicalArtifactsPanelDetail): void => {
      if (destroyed) return;
      if (!detail.active) {
        active = false;
        eventReadView = null;
        el.hidden = true;
        if (markersLayer) markersLayer.hidden = true;
        artifacts = [];
        selectedId = null;
        stopLoop();
        closeComposer();
        return;
      }
      active = true;
      if (detail.showTrigger !== undefined) {
        showTrigger = detail.showTrigger;
      }
      if (detail.readView !== undefined) {
        eventReadView = detail.readView;
      }
      ensureDom();
      if (markersLayer) markersLayer.hidden = false;

      if (detail.counts) counts = detail.counts;
      if (detail.artifacts) artifacts = detail.artifacts;
      if (detail.audibleChimeId !== undefined) audibleChimeId = detail.audibleChimeId;
      if (detail.muted !== undefined) muted = detail.muted;

      if (badgeEl) {
        setText(badgeEl, String(counts.bottle + counts.chime));
      }

      arrival?.render(detail.arrivalPreview);
      composer?.applyStatus(detail.status);

      if (detail.openComposerNonce !== undefined && detail.openComposerNonce > lastOpenNonce) {
        lastOpenNonce = detail.openComposerNonce;
        openComposer();
      }

      composer?.resyncSelects();
      composer?.sync();
      syncInspector();
      syncPanelVisibility();
      projectMarkers();
      syncLoop();
    };

    const onArtifactsEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const detail = normalizePhysicalArtifactsPanelDetail((ev as CustomEvent<unknown>).detail);
      if (!detail) return;
      applyDetail(detail);
    };

    try {
      doc.addEventListener(PHYSICAL_ARTIFACTS_EVENT, onArtifactsEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_READY_EVENT));
      }
    } catch {
      // Isolate throwing replay listeners on mount.
    }

    return {
      render() {
        if (destroyed || !active) return;
        projectMarkers();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        active = false;
        eventReadView = null;
        stopLoop();
        try {
          doc.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, onArtifactsEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        closeComposer();
        markersLayer?.remove();
        markersLayer = null;
        artifacts = [];
        selectedId = null;
        composer?.clearFocusTarget();
        slots = [];
        el.replaceChildren();
        el.hidden = true;
      },
    };
  },
};

export default panel;
