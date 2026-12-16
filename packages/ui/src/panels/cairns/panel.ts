// Signal cairns & beacons panel (`?flags=signal-cairns`, task `sim-signal-cairns`, #171):
// Completely dormant (hidden, zero DOM nodes, zero rAF) unless activated via
// `SIGNAL_CAIRNS_EVENT`. When active, renders:
//   1. Up to 12 projected screen markers (reusing `projectRingPosInto`) with patina opacity
//      and `prefers-reduced-motion` support.
//   2. A keyboard-accessible `<dialog>` composer modal for placing Trail Cairns or Signal
//      Beacons using the closed 4-part Tier 1 phrase wheel (zero free text).
//   3. A compact inspector card for any selected cairn with Track as Waypoint, Copy
//      Permalink, and Remove controls.
// This file orchestrates state, the rAF loop, and teardown; the pieces live in `./panel/`.
import { emptyViewState, type ViewState } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import type { ProjectedMarker } from '../waypoints/project.ts';
import {
  type CairnInspectorCard,
  type CairnTriggerBar,
  createCairnInspectorCard,
  createCairnTriggerBar,
} from './panel/cards.ts';
import { type CairnComposerDialog, createCairnComposerDialog } from './panel/composer.ts';
import {
  type CairnMarkerSlot,
  createCairnMarkersLayer,
  hideAllCairnMarkers,
  projectCairnMarkers,
} from './panel/markers.ts';
import { CAIRNS_CSS } from './panel/styles.ts';
import {
  DEFAULT_SIGNAL_CAIRNS_COUNTS,
  MAX_VISIBLE_CAIRN_MARKERS,
  normalizeSignalCairnsPanelDetail,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  type SignalCairnsActionDetail,
  type SignalCairnsCounts,
  type SignalCairnsPanelDetail,
  type UiCairnItem,
} from './types.ts';

export { CAIRNS_CSS } from './panel/styles.ts';

const CSS = CAIRNS_CSS;

const DEFAULT_COUNTS: SignalCairnsCounts = DEFAULT_SIGNAL_CAIRNS_COUNTS;

const panel: Panel = {
  id: 'cairns',
  area: 'bottom-left',
  order: 54,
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

    // Start completely dormant: zero DOM built and panel hidden until `?flags=signal-cairns`
    // dispatches `SIGNAL_CAIRNS_EVENT` with `{ active: true }`.
    el.hidden = true;

    let active = false;
    let showTrigger = true;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;
    let lastOpenNonce = 0;

    let cairns: readonly UiCairnItem[] = [];
    let counts: SignalCairnsCounts = DEFAULT_COUNTS;
    let eventReadView: ((out: ViewState) => boolean) | null = null;
    let selectedCairnId: string | null = null;

    let slots: CairnMarkerSlot[] = [];
    let markersLayer: HTMLDivElement | null = null;
    let trigger: CairnTriggerBar | null = null;
    let inspector: CairnInspectorCard | null = null;
    let composer: CairnComposerDialog | null = null;

    const isDestroyed = (): boolean => destroyed;

    const dispatchAction = (detail: SignalCairnsActionDetail): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(
            new CustomEvent<SignalCairnsActionDetail>(SIGNAL_CAIRNS_ACTION_EVENT, { detail }),
          );
        }
      } catch {
        // Isolate throwing host listeners so cairn controls remain responsive.
      }
    };

    const hasViewReader = (): boolean => Boolean(api.readViewSnapshot || eventReadView);

    const readActiveView = (out: ViewState): boolean => {
      try {
        if (api.readViewSnapshot?.(out)) return true;
      } catch {
        // Fall through to bridge view reader if api snapshot throws.
      }
      try {
        if (eventReadView?.(out)) return true;
      } catch {
        // Isolate throwing bridge view reader.
      }
      return false;
    };

    const findSelected = (): UiCairnItem | null => {
      if (!selectedCairnId) return null;
      for (let i = 0; i < cairns.length; i++) {
        const c = cairns[i];
        if (c && c.id === selectedCairnId) return c;
      }
      return null;
    };

    const updateKindButtons = (): void => {
      composer?.syncKind();
      if (trigger) setText(trigger.badgeEl, String(counts.trail + counts.beacon));
    };

    const hasVisibleUi = (): boolean =>
      Boolean(
        showTrigger ||
          composer?.isOpen() ||
          (trigger && !trigger.arrivalEl.hidden) ||
          inspector?.isVisible(),
      );

    const syncPanelVisibility = (): void => {
      if (trigger) {
        trigger.barEl.hidden = !showTrigger;
        trigger.openBtn.hidden = !showTrigger;
      }
      el.hidden = !active || !hasVisibleUi();
    };

    const renderInspector = (): void => {
      if (!inspector) return;
      const item = findSelected();
      if (!item) selectedCairnId = null;
      inspector.render(item);
      syncPanelVisibility();
    };

    const openComposer = (): void => {
      composer?.open();
    };

    const closeComposer = (): void => {
      composer?.close();
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const projectMarkers = (): void => {
      const count = Math.min(cairns.length, MAX_VISIBLE_CAIRN_MARKERS);
      if (!active || count === 0 || !readActiveView(viewScratch)) {
        hideAllCairnMarkers(slots);
        return;
      }
      const width = markersLayer?.clientWidth || win?.innerWidth || 1280;
      const height = markersLayer?.clientHeight || win?.innerHeight || 720;
      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad;
      projectCairnMarkers({
        slots,
        cairns,
        count,
        pose: poseScratch,
        radiusM: state.ring.radiusM,
        circumferenceM: state.ring.circumferenceM,
        width,
        height,
        projScratch,
      });
    };

    const frame = (): void => {
      rafId = 0;
      if (destroyed || !active || cairns.length === 0) return;
      projectMarkers();
      if (!destroyed && active && win && cairns.length > 0 && hasViewReader()) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || cairns.length === 0 || !hasViewReader()) {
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
      frag.append(h('style', {}, CSS));

      // 1. Projected markers layer
      const markers = createCairnMarkersLayer({
        doc,
        isDestroyed,
        onMarkerClick: (cairnId) => {
          selectedCairnId = cairnId;
          renderInspector();
        },
      });
      markersLayer = markers.layer;
      slots = markers.slots;
      // Mount directly on `.aw-ui` (outside `.aw-panel`'s `backdrop-filter` containing block)
      // so `position: fixed; inset: 0` spans the full viewport instead of the corner pill (#988).
      const layerHost = el.closest('.aw-ui') ?? doc.body;
      layerHost?.append(markersLayer);

      // 2. Compact corner trigger + optional read-only ?cairn= arrival preview
      trigger = createCairnTriggerBar({ isDestroyed, onOpen: openComposer });
      frag.append(trigger.barEl, trigger.arrivalEl);

      // 3. Compact Cairn Inspector Card
      inspector = createCairnInspectorCard({
        isDestroyed,
        getSelected: findSelected,
        onDeselect: () => {
          selectedCairnId = null;
          renderInspector();
        },
        dispatchAction,
        copyText: (text) => {
          const writer =
            api.copyText ??
            ((t: string) =>
              win?.navigator.clipboard?.writeText
                ? win.navigator.clipboard.writeText(t)
                : Promise.resolve());
          return writer(text);
        },
        toast,
      });
      frag.append(inspector.el);

      // 4. Keyboard-accessible <dialog> composer modal (closed Tier 1 phrase wheel, zero free text)
      composer = createCairnComposerDialog({
        doc,
        isDestroyed,
        getCounts: () => counts,
        getFallbackFocus: () => trigger?.openBtn ?? null,
        dispatchAction,
        toast,
        onWillOpen: () => {
          el.hidden = false;
        },
        releaseInput: () => {
          api.exitPointerLock?.();
          api.releaseGameInput?.();
        },
        onVisibilityChange: syncPanelVisibility,
      });

      frag.append(composer.dialogEl);
      el.append(frag);
      updateKindButtons();
    };

    const applyEventDetail = (rawDetail: SignalCairnsPanelDetail | undefined): void => {
      if (destroyed) return;
      const detail = normalizeSignalCairnsPanelDetail(rawDetail);
      if (!detail?.active) {
        active = false;
        cairns = [];
        eventReadView = null;
        selectedCairnId = null;
        stopLoop();
        if (mountedDom) {
          closeComposer();
          hideAllCairnMarkers(slots);
          if (markersLayer) markersLayer.hidden = true;
          if (inspector) inspector.el.hidden = true;
          if (trigger) trigger.arrivalEl.hidden = true;
        }
        el.hidden = true;
        return;
      }

      active = true;
      if (detail.showTrigger !== undefined) {
        showTrigger = detail.showTrigger;
      }
      ensureDom();
      if (markersLayer) markersLayer.hidden = false;

      if (detail.readView !== undefined) {
        eventReadView = detail.readView;
      }

      if (detail.cairns !== undefined) {
        cairns = detail.cairns;
      }
      if (detail.counts !== undefined) {
        counts = detail.counts;
      }
      if (trigger) {
        const { arrivalEl } = trigger;
        if (detail.arrivalPreview) {
          arrivalEl.hidden = false;
          const kindName =
            detail.arrivalPreview.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn';
          setText(arrivalEl, `Shared ${kindName}: ${detail.arrivalPreview.label}`);
        } else {
          arrivalEl.hidden = true;
        }
      }
      if (detail.statusMessage !== undefined) {
        composer?.applyStatus(detail.statusMessage);
      }

      updateKindButtons();
      renderInspector();
      syncPanelVisibility();
      projectMarkers();
      syncLoop();

      if (
        detail.openComposerNonce !== undefined &&
        detail.openComposerNonce > 0 &&
        detail.openComposerNonce !== lastOpenNonce
      ) {
        lastOpenNonce = detail.openComposerNonce;
        openComposer();
      }
    };

    const onCairnsEvent = (evt: Event): void => {
      if (destroyed || !evt || typeof evt !== 'object') return;
      const detail = (evt as CustomEvent<SignalCairnsPanelDetail | undefined>).detail;
      applyEventDetail(detail);
    };

    try {
      doc.addEventListener(SIGNAL_CAIRNS_EVENT, onCairnsEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(SIGNAL_CAIRNS_READY_EVENT));
      }
    } catch {
      // Isolate throwing replay listeners on mount.
    }

    return {
      render(changed) {
        if (destroyed || !active) return;
        if (changed.size > 0 && !changed.has('ring') && !changed.has('address')) return;
        projectMarkers();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        active = false;
        eventReadView = null;
        stopLoop();
        try {
          doc.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairnsEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        closeComposer();
        markersLayer?.remove();
        markersLayer = null;
        el.replaceChildren();
        el.hidden = true;
        cairns = [];
        selectedCairnId = null;
        slots = [];
        trigger = null;
        inspector = null;
        composer = null;
      },
    };
  },
};

export default panel;
