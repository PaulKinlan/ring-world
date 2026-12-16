// Procedural Resonance Echo-Stones panel (`?flags=echo-stones`, task `audio-echo-stones`, #193):
// Completely dormant (hidden, zero DOM nodes, zero rAF) unless activated via
// `ECHO_STONES_EVENT`. Orchestrates projected marker overlay, proximity & synchronized
// Tier 1 transcript card, and accessible `<dialog>` Echo-Stone composer (`KeyN`).
import { emptyViewState } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import type { ProjectedMarker } from '../waypoints/project.ts';
import { createEchoComposerDialog, type EchoComposerDialog } from './panel/composer.ts';
import {
  createEchoMarkersLayer,
  type EchoMarkerPose,
  type EchoMarkerSlot,
  hideEchoMarkers,
  projectEchoMarkers,
} from './panel/markers.ts';
import { createEchoProximityCard, type EchoProximityCard } from './panel/proximity.ts';
import { ECHO_STONES_CSS } from './panel/styles.ts';
import {
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  type EchoStonesActionDetail,
  type EchoStonesPanelDetail,
  type EchoStonesPlaybackState,
  normalizeEchoStonesPanelDetail,
  type UiEchoPlaybackPolicy,
  type UiEchoStoneItem,
} from './types.ts';

export { ECHO_STONES_CSS } from './panel/styles.ts';

const panel: Panel = {
  id: 'echo-stones',
  area: 'bottom-left',
  order: 55,
  mount({ api, state, el }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();
    const poseScratch: EchoMarkerPose = {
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

    // Completely dormant until `?flags=echo-stones` activates via `ECHO_STONES_EVENT`.
    el.hidden = true;

    let active = false;
    let showTrigger = true;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;
    let lastOpenNonce = 0;

    let stones: readonly UiEchoStoneItem[] = [];
    let nearest: UiEchoStoneItem | null = null;
    let totalCount = 0;
    let maxCount = 24;
    let playbackPolicy: UiEchoPlaybackPolicy = 'manual';
    let playback: EchoStonesPlaybackState | null = null;
    let bridgeReadView: ((out: ReturnType<typeof emptyViewState>) => boolean) | undefined;

    const readActiveView = (): boolean => {
      try {
        if (api.readViewSnapshot?.(viewScratch)) return true;
      } catch {
        // Fall through to bridge view reader if api snapshot throws.
      }
      try {
        if (bridgeReadView?.(viewScratch)) return true;
      } catch {
        // Isolate throwing bridge view reader.
      }
      return false;
    };

    const hasViewReader = (): boolean => Boolean(api.readViewSnapshot || bridgeReadView);

    let markerSlots: EchoMarkerSlot[] = [];
    let markersLayer: HTMLDivElement | null = null;
    let barEl: HTMLDivElement | null = null;
    let openBtn: HTMLButtonElement | null = null;
    let badgeEl: HTMLSpanElement | null = null;
    let proximityCard: EchoProximityCard | null = null;
    let composer: EchoComposerDialog | null = null;

    const dispatchAction = (detail: EchoStonesActionDetail): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(
            new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, { detail }),
          );
        }
      } catch {
        // Isolate throwing host listeners so echo-stone controls stay responsive.
      }
    };

    const updateControls = (): void => {
      composer?.updateControls(nearest);
      if (badgeEl) {
        setText(badgeEl, `${totalCount}/${maxCount}`);
      }
    };

    const hasVisibleUi = (): boolean =>
      Boolean(showTrigger || composer?.isOpen() || proximityCard?.isVisible());

    const syncPanelVisibility = (): void => {
      if (barEl) barEl.hidden = !showTrigger;
      if (openBtn) openBtn.hidden = !showTrigger;
      el.hidden = !active || !hasVisibleUi();
    };

    const renderProximityCard = (): void => {
      proximityCard?.render({ nearest, playback, playbackPolicy });
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const projectMarkers = (): void => {
      projectEchoMarkers({
        active,
        stones,
        playback,
        markersLayer,
        slots: markerSlots,
        win,
        readActiveView,
        viewScratch,
        poseScratch,
        projScratch,
        radiusM: state.ring.radiusM,
        circumferenceM: state.ring.circumferenceM,
      });
    };

    const frame = (): void => {
      rafId = 0;
      if (destroyed || !active || stones.length === 0) return;
      projectMarkers();
      if (!destroyed && active && win && stones.length > 0 && hasViewReader()) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || stones.length === 0 || !hasViewReader()) {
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
      frag.append(h('style', {}, ECHO_STONES_CSS));

      const markers = createEchoMarkersLayer({
        panelEl: el,
        doc,
        isDestroyed: () => destroyed,
        onMarkerClick: (stoneId) => {
          if (playback?.active && playback.stoneId === stoneId) {
            dispatchAction({ type: 'stop' });
          } else {
            dispatchAction({ type: 'play', id: stoneId });
          }
        },
      });
      markersLayer = markers.layer;
      markerSlots = markers.slots;

      // 2. Compact corner trigger button (`KeyN`)
      badgeEl = h('span', { class: 'aw-echo-badge' }, `${totalCount}/${maxCount}`);
      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-echo-open-btn',
          'aria-keyshortcuts': 'N',
        },
        'Echo-Stone',
        badgeEl,
      );
      openBtn.addEventListener('click', () => {
        if (!destroyed) composer?.open(nearest);
      });
      barEl = h('div', { class: 'aw-echo-bar' }, openBtn);
      frag.append(barEl);

      // 3. Proximity & synchronized Tier 1 transcript pill
      proximityCard = createEchoProximityCard({
        isDestroyed: () => destroyed,
        onPlayToggle: () => {
          if (playback?.active) {
            dispatchAction({ type: 'stop' });
          } else if (nearest) {
            dispatchAction({ type: 'play', id: nearest.id });
          }
        },
        onPolicyToggle: () => {
          const next: UiEchoPlaybackPolicy = playbackPolicy === 'auto' ? 'manual' : 'auto';
          playbackPolicy = next;
          renderProximityCard();
          dispatchAction({ type: 'setPolicy', policy: next });
        },
        onVisibilityChange: syncPanelVisibility,
      });
      frag.append(proximityCard.root);

      // 4. Accessible `<dialog>` Echo-Stone Composer (`KeyN`)
      composer = createEchoComposerDialog({
        doc,
        isDestroyed: () => destroyed,
        getNearest: () => nearest,
        getFallbackFocus: () => openBtn,
        dispatchAction,
        onWillOpen: () => {
          el.hidden = false;
          api.exitPointerLock?.();
          api.releaseGameInput?.();
        },
        onVisibilityChange: syncPanelVisibility,
      });
      frag.append(composer.dialogEl);

      el.append(frag);
      updateControls();
      renderProximityCard();
    };

    const onEchoStonesEvent = (evt: Event): void => {
      if (destroyed || !evt || typeof evt !== 'object') return;
      applySnapshot(normalizeEchoStonesPanelDetail((evt as CustomEvent<unknown>).detail));
    };

    /** Applies a detail that has already been through `normalizeEchoStonesPanelDetail`. */
    const applySnapshot = (detail: EchoStonesPanelDetail | null): void => {
      if (destroyed) return;
      if (!detail?.active) {
        active = false;
        stones = [];
        nearest = null;
        playback = null;
        stopLoop();
        if (mountedDom) {
          hideEchoMarkers(markersLayer, markerSlots);
          renderProximityCard();
          composer?.close();
        }
        el.hidden = true;
        return;
      }

      active = true;
      if (detail.showTrigger !== undefined) {
        showTrigger = detail.showTrigger;
      }
      ensureDom();
      syncPanelVisibility();

      if (detail.stones !== undefined) stones = detail.stones;
      if (detail.nearest !== undefined) nearest = detail.nearest;
      if (detail.totalCount !== undefined && Number.isFinite(detail.totalCount)) {
        totalCount = Math.max(0, Math.floor(detail.totalCount));
      }
      if (detail.maxCount !== undefined && Number.isFinite(detail.maxCount)) {
        maxCount = Math.max(1, Math.floor(detail.maxCount));
      }
      if (detail.playbackPolicy === 'manual' || detail.playbackPolicy === 'auto') {
        playbackPolicy = detail.playbackPolicy;
      }
      if (detail.playback !== undefined) playback = detail.playback;
      if (detail.readView !== undefined) bridgeReadView = detail.readView;

      composer?.applyStatus(detail.statusMessage);

      updateControls();
      renderProximityCard();
      projectMarkers();
      syncLoop();

      if (detail.openComposerNonce !== undefined && detail.openComposerNonce > lastOpenNonce) {
        lastOpenNonce = detail.openComposerNonce;
        composer?.open(nearest);
      }
    };

    try {
      doc.addEventListener(ECHO_STONES_EVENT, onEchoStonesEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }

    // `#959` async startup safety: if `?flags=echo-stones` already marked the document active
    // before `mountUi` ran, activate immediately; always dispatch `ECHO_STONES_READY_EVENT`
    // so the controller replays its latest snapshot.
    if (doc.documentElement?.dataset?.[ECHO_STONES_DATASET_KEY] === '1') {
      active = true;
      ensureDom();
      syncPanelVisibility();
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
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
        stopLoop();
        try {
          doc.removeEventListener(ECHO_STONES_EVENT, onEchoStonesEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        composer?.close();
        composer?.clearFocusTarget();
        markersLayer?.remove();
        markersLayer = null;
        markerSlots = [];
        el.replaceChildren();
        el.hidden = true;
        stones = [];
        nearest = null;
        playback = null;
        bridgeReadView = undefined;
      },
    };
  },
};

export default panel;
