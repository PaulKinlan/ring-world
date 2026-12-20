import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  findTransitRoute,
  getTransitLayout,
  type RingContext,
  stationById,
  stationsNear,
  type TransitStation,
} from '@arcward/worldgen';
import { prepareMainRingGenerator, sharedMainRingContext } from '../../shared-ring-context.ts';
import { yieldAnimationFrame } from '../../skeleton/frame-yield.ts';
import type { TransitAudioBridge } from '../audio.ts';
import {
  clampShadowFlickerHz,
  computeTransitDirection,
  computeTransitRidePhase,
  formatStationName,
  normalizeCompressedRideS,
  RIM_DISCOVER_RADIUS_M,
  resolveEffectiveSegmentStates,
  SURFACE_DISCOVER_RADIUS_M,
  shadowBandCountForSpec,
  TRANSIT_RIDE_EVENT,
  type TransitRidePanelDetail,
  type UiTransitActiveRide,
  type UiTransitRoutePreview,
  type UiTransitStation,
  UNDERCROFT_DISCOVER_RADIUS_M,
  worstSegmentState,
} from '../contract.ts';
import {
  applyRelaySpeedToRideS,
  defaultRelayStageForSpec,
  publishPlatform,
  resolveStationLineClass,
  sampleWebTransitCorridorContextInto,
  sampleWebTransitTimetableInto,
  type WebTransitRelayStage,
} from '../relay-bridge.ts';
import type { TransitRideSender } from '../render-bridge.ts';
import {
  type AttachTransitBootOptions,
  buildTrunkCandidateIds,
  isFinitePos,
  isReducedMotionPreferred,
  LOCAL_TRUNK_SCAN_RADIUS_M,
  MAX_UI_STATIONS,
  MIN_QUERY_RADIUS_M,
  posDistance3dM,
  RESCAN_MOVE_THRESHOLD_M,
  type TransitAppHandle,
  type TransitBootState,
  type TransitRenderBridgePayload,
  type TransitUiRefs,
} from './helpers.ts';
import { syncTransitDialogStrip } from './ui.ts';

interface TransitDiscoveryContext {
  readonly app: TransitAppHandle;
  readonly safeOpts: AttachTransitBootOptions;
  readonly doc: Document;
  readonly win: Window | undefined;
  readonly state: TransitBootState;
  readonly ui: TransitUiRefs;
  readonly renderSender: TransitRideSender | null;
  readonly audioBridge: TransitAudioBridge;
}

export interface TransitDiscoveryHelpers {
  getCtx(spec: RingSpec): RingContext;
  flushProgressiveTrunkScan(spec: RingSpec): void;
  startProgressiveTrunkScan(spec: RingSpec, pos: RingPos): void;
  readPlayerPos(): RingPos;
  emitRenderTelemetry(payload: TransitRenderBridgePayload | null): void;
  dispatchPanel(detail: TransitRidePanelDetail): void;
  discoverStationsAround(spec: RingSpec, pos: RingPos, force: boolean): void;
  getRelayStage(stationId: string): WebTransitRelayStage;
  buildSnapshot(spec: RingSpec, pos: RingPos): TransitRidePanelDetail;
  refreshAndPublish(forceScan?: boolean): void;
}

export function createTransitDiscoveryHelpers(
  dctx: TransitDiscoveryContext,
): TransitDiscoveryHelpers {
  const { app, safeOpts, doc, win, state, ui, renderSender, audioBridge } = dctx;

  const getCtx = (spec: RingSpec): RingContext => {
    if (!state.ctx || state.ctx.spec !== spec) {
      state.ctx = sharedMainRingContext(spec);
    }
    return state.ctx;
  };

  const flushProgressiveTrunkScan = (spec: RingSpec): void => {
    if (!state.progressiveTrunkPending) return;
    state.progressiveGen++;
    const c = getCtx(spec);
    for (const id of state.progressiveQueue) {
      stationById(c, id);
    }
    state.progressiveQueue = [];
    state.progressiveTrunkPending = false;
    state.lastScanPos = null;
  };

  const readPlayerPos = (): RingPos => {
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos)) return live.pos;
    } catch {
      // Ignore transient view-read errors.
    }
    try {
      const current = app.readCurrentView?.();
      if (current && isFinitePos(current.pos)) return current.pos;
    } catch {
      // Ignore transient view-read errors.
    }
    return { ts0: 0, s: 0, u: 0, h: 12 };
  };

  const dispatchPanel = (detail: TransitRidePanelDetail): void => {
    state.lastSnapshot = detail;
    if (!detail.active) publishPlatform(app);
    if (typeof CustomEvent === 'function') {
      try {
        doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_EVENT, { detail }));
      } catch {
        // Isolate DOM listener throws from transit state transitions.
      }
    }
    syncTransitDialogStrip(state, ui, doc);
  };

  const emitRenderTelemetry = (payload: TransitRenderBridgePayload | null): void => {
    try {
      safeOpts.onRenderTelemetry?.(payload);
    } catch {
      // Isolate telemetry observer errors.
    }
    if (!renderSender || !state.activeSpec) return;
    let rk: string;
    try {
      rk = ringKey(state.activeSpec);
    } catch {
      return;
    }
    if (!payload) {
      renderSender.clear(rk);
    } else {
      renderSender.send(rk, payload);
    }
  };

  const getRelayStage = (stationId: string): WebTransitRelayStage => {
    if (!stationId) return defaultRelayStageForSpec(state.activeSpec);
    return state.relayStages.get(stationId) ?? defaultRelayStageForSpec(state.activeSpec);
  };

  const discoverStationsAround = (spec: RingSpec, pos: RingPos, force: boolean): void => {
    const c = getCtx(spec);
    const circ = spec.circumferenceM;
    if (
      !force &&
      state.lastScanPos &&
      posDistance3dM(circ, state.lastScanPos, pos) < RESCAN_MOVE_THRESHOLD_M &&
      state.cachedNearby.length > 0
    ) {
      return;
    }

    const layout = getTransitLayout(c);
    const fullRadiusM = Math.min(
      circ * 0.5,
      Math.max(MIN_QUERY_RADIUS_M, Math.hypot(layout.cellSpanS * 1.5, c.halfWidthM + 1000)),
    );
    const radiusM = state.progressiveTrunkPending
      ? Math.min(fullRadiusM, LOCAL_TRUNK_SCAN_RADIUS_M)
      : fullRadiusM;
    state.cachedNearby = stationsNear(c, pos, radiusM).slice(0, MAX_UI_STATIONS);
    state.lastScanPos = { ...pos };
    state.stationListDirty = true;

    // Proximity discovery across surface hubs, buried undercrofts, and rim terminals.
    let nearestStation: TransitStation | undefined;
    let nearestDistM = Infinity;
    for (const st of state.cachedNearby) {
      const targetPos = st.kind === 'buried-undercroft' ? st.vaultPos : st.surfacePos;
      const d = posDistance3dM(circ, pos, targetPos);
      if (d < nearestDistM) {
        nearestDistM = d;
        nearestStation = st;
      }
      const threshold =
        st.kind === 'buried-undercroft'
          ? UNDERCROFT_DISCOVER_RADIUS_M
          : st.kind === 'rim-terminal'
            ? RIM_DISCOVER_RADIUS_M
            : SURFACE_DISCOVER_RADIUS_M;
      if (d <= threshold && !state.discoveredIds.has(st.id)) {
        state.discoveredIds.add(st.id);
        state.discoveredStations.set(st.id, st);
        if (!force && !state.ride) audioBridge.onStationDiscovered(st);
        obs.event('transit.station.discovered', {
          stationId: st.id,
          kind: st.kind,
          method: st.kind === 'buried-undercroft' ? 'undercroft-breach' : 'surface-proximity',
        });
      }
    }

    // Ensure players testing `?flags=transit` at any spawn have an origin hub + starter trunk.
    if (!safeOpts.strictProximityOnly && state.cachedNearby.length > 0) {
      const anchor =
        state.cachedNearby.find((s) => s.accessibleFromSurface) ?? state.cachedNearby[0];
      if (anchor) {
        if (!state.currentStationId) state.currentStationId = anchor.id;
        state.discoveredIds.add(anchor.id);
        state.discoveredStations.set(anchor.id, anchor);
        let extraUnlocked = 0;
        for (const st of state.cachedNearby) {
          if (st.id === anchor.id) continue;
          if (st.kind === 'buried-undercroft') continue;
          if (!state.discoveredIds.has(st.id) && extraUnlocked < 4) {
            state.discoveredIds.add(st.id);
            state.discoveredStations.set(st.id, st);
            extraUnlocked++;
          }
        }
      }
    }
    // A starter trunk must not keep the old origin after walking to a new platform.
    if (
      nearestStation &&
      state.discoveredIds.has(nearestStation.id) &&
      (safeOpts.strictProximityOnly || nearestDistM <= SURFACE_DISCOVER_RADIUS_M)
    ) {
      state.currentStationId = nearestStation.id;
    }

    if (
      !state.selectedStationId ||
      !state.cachedNearby.some((s) => s.id === state.selectedStationId)
    ) {
      const candidate =
        state.cachedNearby.find(
          (s) => s.id !== state.currentStationId && state.discoveredIds.has(s.id),
        ) ??
        state.cachedNearby.find((s) => s.id !== state.currentStationId) ??
        state.cachedNearby[0];
      state.selectedStationId = candidate?.id;
    }
  };

  const buildSnapshot = (spec: RingSpec, pos: RingPos): TransitRidePanelDetail => {
    const c = getCtx(spec);
    const reducedMotion = isReducedMotionPreferred(win);
    const originStation =
      (state.currentStationId ? stationById(c, state.currentStationId) : null) ??
      state.cachedNearby.find((s) => s.id === state.currentStationId) ??
      state.discoveredStations.get(state.currentStationId ?? '') ??
      state.cachedNearby[0] ??
      null;
    const originPos = originStation?.surfacePos ?? pos;

    if (originStation) {
      const clockS = app.readCurrentView?.()?.timeS ?? 0;
      sampleWebTransitTimetableInto(
        spec,
        originStation,
        getRelayStage(originStation.id),
        resolveStationLineClass(originStation),
        clockS,
        state.timetableScratch,
      );
      state.hasTimetable = true;
    } else {
      state.hasTimetable = false;
    }

    const activeRelayStage = originStation
      ? getRelayStage(originStation.id)
      : defaultRelayStageForSpec(spec);
    sampleWebTransitCorridorContextInto(
      spec,
      pos,
      state.ride !== null,
      activeRelayStage,
      state.corridorScratch,
    );
    state.hasCorridorContext = true;

    if (state.stationListDirty) {
      const mergedStations = new Map<string, TransitStation>();
      for (const st of state.cachedNearby) mergedStations.set(st.id, st);
      for (const [id, st] of state.discoveredStations) {
        if (!mergedStations.has(id) && mergedStations.size < MAX_UI_STATIONS) {
          mergedStations.set(id, st);
        }
      }

      const nextStations: UiTransitStation[] = [];
      for (const st of mergedStations.values()) {
        const distKm = Math.abs(deltaPosS(originPos, st.surfacePos, spec.circumferenceM)) / 1000;
        const dir = computeTransitDirection(spec, originPos, st.surfacePos);
        const route =
          originStation && originStation.id !== st.id
            ? findTransitRoute(c, originStation.id, st.id, { allowBroken: true })
            : null;
        const segStates = route ? resolveEffectiveSegmentStates(route, state.repairedKeys) : [];
        const segState = route ? worstSegmentState(segStates) : 'intact';
        const brokenHops = segStates.filter((s) => s === 'broken').length;
        const estRideS = route
          ? applyRelaySpeedToRideS(
              normalizeCompressedRideS(route),
              originStation ? getRelayStage(originStation.id) : defaultRelayStageForSpec(spec),
              getRelayStage(st.id),
            )
          : 0;

        nextStations.push({
          id: st.id,
          name: formatStationName(spec, st),
          kind: st.kind,
          lineIds: st.lineIds,
          unlocked: state.discoveredIds.has(st.id),
          accessibleFromSurface: st.accessibleFromSurface,
          distanceKm: distKm,
          direction: dir,
          segmentState: segState,
          estimatedRideS: estRideS,
          brokenHops,
        });
      }
      state.cachedUiStations = nextStations;
      state.stationListDirty = false;
    }
    const stations = state.cachedUiStations;

    let routePreview: UiTransitRoutePreview | null = null;
    if (originStation && state.selectedStationId && state.selectedStationId !== originStation.id) {
      const selected =
        stationById(c, state.selectedStationId) ??
        state.cachedNearby.find((s) => s.id === state.selectedStationId);
      const route = selected
        ? findTransitRoute(c, originStation.id, selected.id, { allowBroken: true })
        : null;
      if (selected && route) {
        const segStates = resolveEffectiveSegmentStates(route, state.repairedKeys);
        const brokenHops = segStates.filter((s) => s === 'broken').length;
        routePreview = {
          fromId: originStation.id,
          toId: selected.id,
          direction: computeTransitDirection(spec, originStation.surfacePos, selected.surfacePos),
          distanceKm: route.distanceM / 1000,
          compressedRideS: applyRelaySpeedToRideS(
            normalizeCompressedRideS(route),
            getRelayStage(originStation.id),
            getRelayStage(selected.id),
          ),
          brokenHops,
          rimTerminal: originStation.kind === 'rim-terminal' || selected.kind === 'rim-terminal',
          segmentStates: segStates,
        };
      }
    }

    let rideHud: UiTransitActiveRide | null = null;
    if (state.ride) {
      const progress = Math.min(1, Math.max(0, state.ride.elapsedS / state.ride.totalDurationS));
      const remainingS = Math.max(0, state.ride.totalDurationS - state.ride.elapsedS);
      const phase = computeTransitRidePhase(progress, state.ride.isRimExpress);
      rideHud = {
        phase,
        fromName: formatStationName(spec, state.ride.from),
        toName: formatStationName(spec, state.ride.to),
        direction: state.ride.direction,
        progress,
        remainingS,
        totalDurationS: state.ride.totalDurationS,
        speedKms: state.ride.visualSpeedMps / 1000,
        effectiveG: state.lastEffectiveG,
        rimWeightless: state.lastWeightless,
        shadowBandCount: shadowBandCountForSpec(spec),
        shadowFlickerPhase: state.flickerScratch.bandPhase,
        shadowFlickerHz: clampShadowFlickerHz(state.flickerScratch.flickerHz, reducedMotion),
      };
    }

    publishPlatform(
      app,
      originStation &&
        originStation.kind !== 'buried-undercroft' &&
        originStation.lineIds.length &&
        state.discoveredIds.has(originStation.id)
        ? {
            spec,
            station: originStation,
            timetable: state.timetableScratch,
            reducedMotion,
            ride: rideHud,
          }
        : undefined,
    );
    return {
      active: true,
      openDialog: state.openDialog,
      reducedMotion,
      currentStationId: originStation?.id,
      currentStationName: originStation ? formatStationName(spec, originStation) : undefined,
      stations,
      routePreview,
      ride: rideHud,
      statusMessage: state.statusMessage,
    };
  };

  const refreshAndPublish = (forceScan = false): void => {
    if (state.stopped || !state.activeSpec) return;
    const pos = readPlayerPos();
    discoverStationsAround(state.activeSpec, pos, forceScan);
    if (!state.ride) audioBridge.syncIdle(pos, state.cachedNearby[0], state.activeSpec);
    dispatchPanel(buildSnapshot(state.activeSpec, pos));
  };

  const startProgressiveTrunkScan = (spec: RingSpec, pos: RingPos): void => {
    const pending = prepareMainRingGenerator(spec);
    if (pending) {
      const gen = ++state.progressiveGen;
      state.progressiveTrunkPending = false;
      state.progressiveQueue = [];
      void pending.then((ready) => {
        if (!ready || state.stopped || gen !== state.progressiveGen || state.activeSpec !== spec)
          return;
        startProgressiveTrunkScan(spec, readPlayerPos());
        refreshAndPublish(true);
      });
      return;
    }
    if (!safeOpts.progressiveTrunkScan) {
      state.progressiveTrunkPending = false;
      state.progressiveQueue = [];
      return;
    }
    state.progressiveTrunkPending = true;
    const gen = ++state.progressiveGen;
    const c = getCtx(spec);
    const layout = getTransitLayout(c);
    const fullRadiusM = Math.min(
      spec.circumferenceM * 0.5,
      Math.max(MIN_QUERY_RADIUS_M, Math.hypot(layout.cellSpanS * 1.5, c.halfWidthM + 1000)),
    );
    state.progressiveQueue = buildTrunkCandidateIds(c, pos, fullRadiusM);
    void (async () => {
      while (state.progressiveQueue.length > 0) {
        await yieldAnimationFrame();
        if (state.stopped || gen !== state.progressiveGen || state.activeSpec !== spec) return;
        const nextId = state.progressiveQueue.shift();
        if (nextId) stationById(c, nextId);
      }
      if (state.stopped || gen !== state.progressiveGen || state.activeSpec !== spec) return;
      state.progressiveTrunkPending = false;
      refreshAndPublish(true);
    })();
  };

  return {
    getCtx,
    flushProgressiveTrunkScan,
    startProgressiveTrunkScan,
    readPlayerPos,
    emitRenderTelemetry,
    dispatchPanel,
    discoverStationsAround,
    getRelayStage,
    buildSnapshot,
    refreshAndPublish,
  };
}
