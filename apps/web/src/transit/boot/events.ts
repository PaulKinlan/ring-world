import { PROTOCOL_VERSION } from '@arcward/core';
import type { AppRingUpdate } from '../../app.ts';
import type { TransitAudioBridge } from '../audio.ts';
import {
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitRideActionDetail,
} from '../contract.ts';
import {
  parseRelayStage,
  TRANSIT_RELAY_REPAIRED_EVENT,
  type TransitRelayRepairedDetail,
} from '../relay-bridge.ts';
import type { TransitRideSender } from '../render-bridge.ts';
import type { TransitRideActions } from './actions.ts';
import type { TransitDiscoveryHelpers } from './discovery.ts';
import {
  type AttachTransitBootOptions,
  sanitizeTransitStationId,
  shouldCloseTransitOnEscape,
  shouldIgnoreTransitHotkey,
  TRANSIT_POLL_MS,
  TRANSIT_RIDE_STEP_MS,
  type TransitAppHandle,
  type TransitBootState,
  type TransitUiRefs,
} from './helpers.ts';
import { releaseTransitV3Styles, removeTransitDialogStrip } from './ui.ts';

interface TransitEventsContext {
  readonly app: TransitAppHandle;
  readonly safeOpts: AttachTransitBootOptions;
  readonly doc: Document;
  readonly win: Window | undefined;
  readonly state: TransitBootState;
  readonly ui: TransitUiRefs;
  readonly renderSender: TransitRideSender | null;
  readonly audioBridge: TransitAudioBridge;
  readonly discovery: TransitDiscoveryHelpers;
  readonly actions: TransitRideActions;
}

export function attachTransitBootListeners(ectx: TransitEventsContext): () => void {
  const { app, safeOpts, doc, win, state, ui, renderSender, audioBridge, discovery, actions } =
    ectx;

  const onReady = (): void => {
    if (state.stopped) return;
    discovery.refreshAndPublish(false);
  };

  const onAction = (ev: Event): void => {
    if (state.stopped || !ev || typeof ev !== 'object') return;
    const custom = ev as CustomEvent<TransitRideActionDetail>;
    actions.handleAction(custom.detail);
  };

  const onRelayRepaired = (ev: Event): void => {
    if (state.stopped || !ev || typeof ev !== 'object') return;
    const detail = (ev as CustomEvent<TransitRelayRepairedDetail>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
      actions.restoreRelayInternal();
      return;
    }
    const stationId = Object.hasOwn(detail, 'stationId')
      ? sanitizeTransitStationId(detail.stationId)
      : undefined;
    const stage = Object.hasOwn(detail, 'stage') ? parseRelayStage(detail.stage) : undefined;
    const worldPos = Object.hasOwn(detail, 'worldPos') ? detail.worldPos : undefined;
    const radiusM = Object.hasOwn(detail, 'radiusM') ? detail.radiusM : undefined;
    actions.restoreRelayInternal(stationId, stage, worldPos, radiusM);
  };

  const onKeyDown = (ev: Event): void => {
    if (state.stopped) return;
    const ke = ev as KeyboardEvent;
    if (shouldCloseTransitOnEscape(ke, doc, state.openDialog)) {
      ke.preventDefault();
      ke.stopPropagation?.();
      state.openDialog = false;
      discovery.refreshAndPublish(false);
      return;
    }
    if (shouldIgnoreTransitHotkey(ke, doc)) return;
    ke.preventDefault();
    state.openDialog = !state.openDialog;
    if (state.openDialog) {
      if (state.activeSpec) discovery.flushProgressiveTrunkScan(state.activeSpec);
      app.exitPointerLock?.();
    }
    discovery.refreshAndPublish(state.openDialog);
  };

  doc.addEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
  doc.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
  doc.addEventListener(TRANSIT_RELAY_REPAIRED_EVENT, onRelayRepaired);
  win?.addEventListener('keydown', onKeyDown, true);

  const removeRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (state.stopped) return;
    state.progressiveGen++;
    const interruptedRide = state.ride;
    state.ride = null;
    discovery.emitRenderTelemetry(null);
    if (interruptedRide) {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: interruptedRide.preRideMode });
    }
    state.activeSpec = next.spec;
    state.ctx = null;
    state.lastScanPos = null;
    state.cachedNearby = [];
    state.cachedUiStations = [];
    state.stationListDirty = true;
    state.discoveredIds.clear();
    state.discoveredStations.clear();
    state.repairedKeys.clear();
    state.relayStages.clear();
    state.hasTimetable = false;
    state.hasCorridorContext = false;
    state.currentStationId = undefined;
    state.selectedStationId = undefined;
    state.openDialog = false;
    state.statusMessage = undefined;
    discovery.emitRenderTelemetry(null);
    if (!state.activeSpec) {
      discovery.dispatchPanel({ active: false, openDialog: false });
      return;
    }
    audioBridge.onRingSwap(state.activeSpec);
    discovery.startProgressiveTrunkScan(state.activeSpec, discovery.readPlayerPos());
    discovery.refreshAndPublish(true);
  });

  // Initial proximity scan & HUD hydration.
  if (state.activeSpec) {
    discovery.startProgressiveTrunkScan(state.activeSpec, discovery.readPlayerPos());
  }
  discovery.refreshAndPublish(true);

  const rawInterval = safeOpts.intervalMs ?? TRANSIT_RIDE_STEP_MS;
  const intervalMs =
    rawInterval === 0
      ? 0
      : Number.isFinite(rawInterval) && rawInterval > 0
        ? Math.min(2_147_483_647, Math.max(16, rawInterval))
        : TRANSIT_RIDE_STEP_MS;
  const nowFn = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const initialNow = nowFn();
  let lastWallMs = Number.isFinite(initialNow) ? initialNow : 0;
  let idleAccumMs = 0;
  let stationaryMs = 0;
  const lastPos = { ...discovery.readPlayerPos() };
  const timerId =
    intervalMs > 0 && win
      ? win.setInterval(() => {
          const now = nowFn();
          const dtMs = Number.isFinite(now) ? Math.max(1, now - lastWallMs) : intervalMs;
          if (Number.isFinite(now)) lastWallMs = now;
          if (state.ride) {
            idleAccumMs = 0;
            stationaryMs = 0;
            actions.tick(dtMs / 1000);
            return;
          }
          idleAccumMs += dtMs;
          if (idleAccumMs >= TRANSIT_POLL_MS) {
            stationaryMs += idleAccumMs;
            idleAccumMs = 0;
            // Keep proximity checks responsive while moving, but only refresh
            // the closed selector's discovery and idle audio once a second at rest.
            const pos = discovery.readPlayerPos();
            if (
              !state.openDialog &&
              stationaryMs < 1000 &&
              pos.ts0 === lastPos.ts0 &&
              pos.s === lastPos.s &&
              pos.u === lastPos.u &&
              pos.h === lastPos.h
            )
              return;
            Object.assign(lastPos, pos);
            actions.tick(stationaryMs / 1000);
            stationaryMs = 0;
          }
        }, intervalMs)
      : undefined;
  (timerId as { unref?: () => void } | undefined)?.unref?.();

  return (): void => {
    if (state.stopped) return;
    state.stopped = true;
    state.progressiveGen++;
    state.progressiveQueue = [];
    state.progressiveTrunkPending = false;
    removeTransitDialogStrip(ui);
    releaseTransitV3Styles(doc);
    if (timerId !== undefined && win) {
      try {
        win.clearInterval(timerId);
      } catch {
        // Isolate teardown errors.
      }
    }
    try {
      removeRingChange?.();
    } catch {
      // Isolate teardown errors.
    }
    try {
      doc.removeEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
      doc.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
      doc.removeEventListener(TRANSIT_RELAY_REPAIRED_EVENT, onRelayRepaired);
      win?.removeEventListener('keydown', onKeyDown, true);
    } catch {
      // Isolate teardown errors.
    }
    const interruptedRide = state.ride;
    state.ride = null;
    if (interruptedRide) {
      try {
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setMode',
          mode: interruptedRide.preRideMode,
        });
      } catch {
        // Isolate teardown errors.
      }
    }
    discovery.emitRenderTelemetry(null);
    try {
      audioBridge.stop();
    } catch {
      // Isolate teardown errors.
    }
    try {
      renderSender?.close();
    } catch {
      // Isolate teardown errors.
    }
    state.discoveredIds.clear();
    state.discoveredStations.clear();
    state.repairedKeys.clear();
    state.relayStages.clear();
    state.hasTimetable = false;
    state.hasCorridorContext = false;
    state.cachedNearby = [];
    state.cachedUiStations = [];
    state.ctx = null;
    discovery.dispatchPanel({ active: false, openDialog: false });
  };
}
