import { absS, deltaPosS, PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { findTransitRoute, stationById, type TransitStation } from '@arcward/worldgen';
import type { TransitAudioBridge } from '../audio.ts';
import {
  clampShadowFlickerHz,
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  effectiveGravityG,
  formatStationName,
  isWeightlessRegime,
  normalizeCompressedRideS,
  resolveEffectiveSegmentStates,
  sampleCompressedRidePose,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  type TransitFlickerSample,
  type TransitRideActionDetail,
  toSimDirection,
  transitSegmentKey,
} from '../contract.ts';
import {
  applyRelaySpeedToRideS,
  defaultRelayStageForSpec,
  nextMonotonicRelayStage,
  snapTransitArrivalToSafeLandStrip,
  type TransitRelayRestoreResult,
  WEB_TRANSIT_RELAY_FREQUENCY_BOOST,
  WEB_TRANSIT_RELAY_SPEED_BOOST,
  type WebTransitRelayStage,
} from '../relay-bridge.ts';
import type { TransitDiscoveryHelpers } from './discovery.ts';
import {
  type ActiveRideState,
  isFinitePos,
  isReducedMotionPreferred,
  posDistance3dM,
  sanitizeTransitStationId,
  type TransitAppHandle,
  type TransitBootState,
} from './helpers.ts';

interface TransitActionsContext {
  readonly app: TransitAppHandle;
  readonly win: Window | undefined;
  readonly state: TransitBootState;
  readonly audioBridge: TransitAudioBridge;
  readonly discovery: TransitDiscoveryHelpers;
  readonly sampleFlicker: (
    spec: RingSpec,
    posS: number,
    posU: number,
    timeS: number,
    speedSMps: number,
    speedUMps: number,
    reducedMotion: boolean,
    out: TransitFlickerSample,
  ) => void;
}

export interface TransitRideActions {
  tick(dtS: number): void;
  handleAction(detail: TransitRideActionDetail | null | undefined): void;
  restoreRelayInternal(
    stationId?: string,
    requestedStage?: WebTransitRelayStage,
    worldPos?: RingPos,
    radiusM?: number,
  ): TransitRelayRestoreResult;
}

export function createTransitRideActions(actx: TransitActionsContext): TransitRideActions {
  const { app, win, state, audioBridge, discovery, sampleFlicker } = actx;

  const completeRide = (spec: RingSpec, activeRide: ActiveRideState): void => {
    const landPos: RingPos = {
      ts0: activeRide.to.surfacePos.ts0,
      s: activeRide.to.surfacePos.s,
      u: activeRide.to.surfacePos.u,
      h: activeRide.to.surfacePos.h + TRANSIT_DEFAULT_EYE_HEIGHT_M,
    };
    snapTransitArrivalToSafeLandStrip(spec, landPos, landPos);
    const finalMode = activeRide.to.kind === 'rim-terminal' ? 'fly' : 'walk';
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: finalMode });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: landPos,
      look: [0, 0],
    });
    state.discoveredIds.add(activeRide.to.id);
    state.discoveredStations.set(activeRide.to.id, activeRide.to);
    state.currentStationId = activeRide.to.id;
    state.selectedStationId = activeRide.to.id;
    state.ride = null;
    state.statusMessage = `Arrived at ${formatStationName(spec, activeRide.to)}.`;
    discovery.emitRenderTelemetry(null);
    audioBridge.onArrival(activeRide.to, activeRide.direction, spec);
    obs.event('transit.ride.completed', {
      fromId: activeRide.from.id,
      toId: activeRide.to.id,
      distanceM: Math.round(activeRide.route.distanceM),
      durationS: Math.round(activeRide.totalDurationS),
      rimExpress: activeRide.isRimExpress,
    });
    discovery.discoverStationsAround(spec, landPos, true);
    discovery.dispatchPanel(discovery.buildSnapshot(spec, landPos));
  };

  const tick = (dtS: number): void => {
    if (state.stopped || !state.activeSpec) return;
    const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 1) : 0;

    if (!state.ride) {
      discovery.refreshAndPublish(false);
      return;
    }

    // Keep the accessible boarding announcement, but skip the entire camera
    // sweep on the following tick, including when the preference changes mid-ride.
    const reducedMotion = isReducedMotionPreferred(win);
    if (reducedMotion && state.ride.elapsedS > 0) {
      completeRide(state.activeSpec, state.ride);
      return;
    }
    state.ride.elapsedS += safeDt;
    const progress = Math.min(1, Math.max(0, state.ride.elapsedS / state.ride.totalDurationS));
    if (progress >= 1) {
      completeRide(state.activeSpec, state.ride);
      return;
    }

    const { dsDerivScale, duDerivScale } = sampleCompressedRidePose(
      state.activeSpec,
      state.ride.from.surfacePos,
      state.ride.to.surfacePos,
      progress,
      state.ride.from.surfacePos.h,
      state.ride.to.surfacePos.h,
      state.ride.from.vaultPos.h,
      state.ride.to.vaultPos.h,
      state.ride.isRimExpress,
      state.ridePosScratch,
      state.rideLookScratch,
      TRANSIT_DEFAULT_EYE_HEIGHT_M,
    );
    if (!reducedMotion) {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: state.ridePosScratch,
        look: [state.rideLookScratch.yaw, state.rideLookScratch.pitch],
      });
    }
    const simDir = toSimDirection(state.ride.direction);
    const physicalSpeedMps = computePhysicalCarriageSpeedMps(
      state.activeSpec,
      simDir,
      state.ride.isRimExpress,
      state.ridePosScratch.h,
      progress,
    );
    state.lastEffectiveG = effectiveGravityG(
      state.activeSpec,
      physicalSpeedMps,
      state.ridePosScratch.h,
    );
    state.lastWeightless = isWeightlessRegime(state.lastEffectiveG);

    const ds = deltaPosS(
      state.ride.from.surfacePos,
      state.ride.to.surfacePos,
      state.activeSpec.circumferenceM,
    );
    const du = state.ride.to.surfacePos.u - state.ride.from.surfacePos.u;
    const speedS_Mps = (ds * dsDerivScale) / state.ride.totalDurationS;
    const speedU_Mps = (du * duDerivScale) / state.ride.totalDurationS;
    const timeS = app.readCurrentView?.()?.timeS ?? 0;

    sampleFlicker(
      state.activeSpec,
      absS(state.ridePosScratch),
      state.ridePosScratch.u,
      timeS,
      speedS_Mps,
      speedU_Mps,
      reducedMotion,
      state.flickerScratch,
    );

    discovery.emitRenderTelemetry({
      phase: 'riding',
      direction: simDir,
      isRimExpress: state.ride.isRimExpress,
      progress,
      visualSpeedMps: state.ride.visualSpeedMps,
      effectiveG: state.lastEffectiveG,
      weightless: state.lastWeightless,
      altitudeM: state.ridePosScratch.h,
      flicker: {
        sunVisible: state.flickerScratch.sunVisible,
        dayNightTransitionsPerS: state.flickerScratch.dayNightTransitionsPerS,
        flickerHz: clampShadowFlickerHz(state.flickerScratch.flickerHz, reducedMotion),
        bandPhase: state.flickerScratch.bandPhase,
        safePulseGain: state.flickerScratch.safePulseGain,
        epilepsySafeClamped: state.flickerScratch.epilepsySafeClamped,
      },
      reducedMotion,
    });
    audioBridge.syncRide({
      spec: state.activeSpec,
      altitudeM: state.ridePosScratch.h,
      visualSpeedMps: state.ride.visualSpeedMps,
      physicalSpeedMps,
      direction: state.ride.direction,
      isRimExpress: state.ride.isRimExpress,
      nearestStation: state.ride.to,
    });

    discovery.dispatchPanel(discovery.buildSnapshot(state.activeSpec, state.ridePosScratch));
  };

  const handleAction = (detail: TransitRideActionDetail | null | undefined): void => {
    if (
      state.stopped ||
      !state.activeSpec ||
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'action')
    ) {
      return;
    }
    const c = discovery.getCtx(state.activeSpec);

    switch (detail.action) {
      case 'open-selector': {
        state.openDialog = true;
        discovery.flushProgressiveTrunkScan(state.activeSpec);
        app.exitPointerLock?.();
        discovery.refreshAndPublish(true);
        break;
      }
      case 'close-selector': {
        state.openDialog = false;
        discovery.refreshAndPublish(false);
        break;
      }
      case 'select-station': {
        const cleanStationId = Object.hasOwn(detail, 'stationId')
          ? sanitizeTransitStationId(detail.stationId)
          : undefined;
        if (cleanStationId) {
          state.selectedStationId = cleanStationId;
          state.statusMessage = undefined;
          discovery.refreshAndPublish(false);
        }
        break;
      }
      case 'repair-segment': {
        const fromId = Object.hasOwn(detail, 'fromId')
          ? sanitizeTransitStationId(detail.fromId)
          : undefined;
        const toId = Object.hasOwn(detail, 'toId')
          ? sanitizeTransitStationId(detail.toId)
          : undefined;
        if (!fromId || !toId) break;
        const route = findTransitRoute(c, fromId, toId, { allowBroken: true });
        if (!route) break;
        let repaired = 0;
        for (const hop of route.hops) {
          if (hop.state !== 'intact') {
            const key = transitSegmentKey(hop.fromId, hop.toId);
            if (!state.repairedKeys.has(key)) {
              state.repairedKeys.add(key);
              repaired++;
            }
          }
        }
        state.statusMessage =
          repaired > 0
            ? `Repaired ${repaired} degraded/broken transit segment${repaired === 1 ? '' : 's'}.`
            : 'Transit corridor is already intact.';
        obs.event('transit.segment.repaired', {
          fromId,
          toId,
          repaired,
        });
        state.stationListDirty = true;
        discovery.refreshAndPublish(false);
        break;
      }
      case 'board-route': {
        const fromId = Object.hasOwn(detail, 'fromId')
          ? sanitizeTransitStationId(detail.fromId)
          : undefined;
        const toId = Object.hasOwn(detail, 'toId')
          ? sanitizeTransitStationId(detail.toId)
          : undefined;
        if (state.ride || !fromId || !toId) break;
        discovery.flushProgressiveTrunkScan(state.activeSpec);
        const fromSt = stationById(c, fromId) ?? state.cachedNearby.find((s) => s.id === fromId);
        const toSt = stationById(c, toId) ?? state.cachedNearby.find((s) => s.id === toId);
        if (!fromSt || !toSt || fromSt.id === toSt.id) break;
        if (!state.discoveredIds.has(toSt.id)) {
          state.statusMessage = 'Discover destination station before boarding.';
          discovery.refreshAndPublish(false);
          break;
        }
        const route = findTransitRoute(c, fromSt.id, toSt.id, { allowBroken: true });
        if (!route) {
          state.statusMessage = 'No transit corridor connects those stations.';
          discovery.refreshAndPublish(false);
          break;
        }
        const segStates = resolveEffectiveSegmentStates(route, state.repairedKeys);
        const brokenCount = segStates.filter((s) => s === 'broken').length;
        if (brokenCount > 0) {
          state.statusMessage = 'Repair broken transit segment before boarding.';
          discovery.refreshAndPublish(false);
          break;
        }

        const totalDurationS = Math.max(
          1,
          applyRelaySpeedToRideS(
            normalizeCompressedRideS(route),
            discovery.getRelayStage(fromSt.id),
            discovery.getRelayStage(toSt.id),
          ),
        );
        const isRimExpress = fromSt.kind === 'rim-terminal' || toSt.kind === 'rim-terminal';
        const preRideMode = app.readCurrentView?.()?.mode === 'fly' ? 'fly' : 'walk';
        const rawDir = Object.hasOwn(detail, 'direction') ? detail.direction : undefined;
        const direction =
          rawDir === 'spinward' || rawDir === 'antispin' || rawDir === 'cross-ring'
            ? rawDir
            : computeTransitDirection(state.activeSpec, fromSt.surfacePos, toSt.surfacePos);

        state.ride = {
          route,
          from: fromSt,
          to: toSt,
          direction,
          isRimExpress,
          preRideMode,
          totalDurationS,
          visualSpeedMps: route.distanceM / totalDurationS,
          elapsedS: 0,
        };
        state.openDialog = false;
        state.statusMessage = `Departing ${formatStationName(state.activeSpec, fromSt)} for ${formatStationName(state.activeSpec, toSt)}.`;
        obs.event('transit.ride.started', {
          fromId: fromSt.id,
          toId: toSt.id,
          direction,
          distanceM: Math.round(route.distanceM),
          compressedRideS: Math.round(totalDurationS),
          isRimExpress,
        });
        audioBridge.onDeparture(fromSt, direction, isRimExpress, state.activeSpec);
        tick(0.016);
        break;
      }
      case 'abort-ride': {
        if (!state.ride) break;
        const aborted = state.ride;
        state.ride = null;
        discovery.emitRenderTelemetry(null);
        const rawPos = discovery.readPlayerPos();
        const safePos: RingPos = {
          ts0: rawPos.ts0,
          s: rawPos.s,
          u: rawPos.u,
          h: rawPos.h,
        };
        const nudgedOffGlass = snapTransitArrivalToSafeLandStrip(state.activeSpec, rawPos, safePos);
        audioBridge.onAbort(safePos, state.activeSpec);
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setMode',
          mode: aborted.isRimExpress ? 'fly' : 'walk',
        });
        if (nudgedOffGlass) {
          app.sim?.send({
            v: PROTOCOL_VERSION,
            type: 'teleport',
            pos: safePos,
            look: [0, 0],
          });
        }
        state.statusMessage = nudgedOffGlass
          ? `Aborted transit ride — anchored safely to Land Strip near ${formatStationName(state.activeSpec, aborted.from)}.`
          : `Aborted transit ride near ${formatStationName(state.activeSpec, aborted.from)}.`;
        obs.event('transit.ride.aborted', {
          fromId: aborted.from.id,
          toId: aborted.to.id,
          nudgedOffGlass,
        });
        discovery.dispatchPanel(discovery.buildSnapshot(state.activeSpec, safePos));
        break;
      }
    }
  };

  const restoreRelayInternal = (
    stationId?: string,
    requestedStage?: WebTransitRelayStage,
    worldPos?: RingPos,
    radiusM?: number,
  ): TransitRelayRestoreResult => {
    const fallbackStage = defaultRelayStageForSpec(state.activeSpec);
    if (state.stopped || !state.activeSpec) {
      return {
        ok: false,
        changed: false,
        stationId: null,
        previousStage: fallbackStage,
        stage: fallbackStage,
        speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[fallbackStage],
        frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[fallbackStage],
      };
    }

    const c = discovery.getCtx(state.activeSpec);
    let targetStation: TransitStation | null = null;
    if (typeof stationId === 'string' && stationId.length > 0) {
      targetStation =
        stationById(c, stationId) ??
        state.cachedNearby.find((s) => s.id === stationId) ??
        state.discoveredStations.get(stationId) ??
        null;
    }
    if (!targetStation && worldPos && isFinitePos(worldPos)) {
      const limitM =
        typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 2_000;
      let bestDist = limitM;
      for (const st of state.cachedNearby) {
        const d = posDistance3dM(state.activeSpec.circumferenceM, worldPos, st.surfacePos);
        if (d <= bestDist) {
          bestDist = d;
          targetStation = st;
        }
      }
    }
    if (!targetStation) {
      const fallbackId = state.currentStationId ?? state.cachedNearby[0]?.id;
      if (fallbackId) {
        targetStation =
          stationById(c, fallbackId) ??
          state.cachedNearby.find((s) => s.id === fallbackId) ??
          state.discoveredStations.get(fallbackId) ??
          null;
      }
    }

    const resolvedId =
      targetStation?.id ??
      (typeof stationId === 'string' && stationId.length > 0 ? stationId : null);
    if (!resolvedId) {
      return {
        ok: false,
        changed: false,
        stationId: null,
        previousStage: fallbackStage,
        stage: fallbackStage,
        speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[fallbackStage],
        frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[fallbackStage],
      };
    }

    const previousStage = discovery.getRelayStage(resolvedId);
    const nextStage = nextMonotonicRelayStage(previousStage, requestedStage);
    const changed = nextStage !== previousStage;
    state.relayStages.set(resolvedId, nextStage);

    if (nextStage === 'online') {
      state.discoveredIds.add(resolvedId);
      if (targetStation) state.discoveredStations.set(resolvedId, targetStation);
    }

    if (changed) {
      state.stationListDirty = true;
      const label = targetStation ? formatStationName(state.activeSpec, targetStation) : resolvedId;
      state.statusMessage =
        nextStage === 'online'
          ? `Transit relay online at ${label} (2x frequency, 1.45x corridor speed).`
          : `Transit relay salvaged at ${label} (1.35x frequency, 1.18x corridor speed).`;
      obs.event('transit.relay.repaired', {
        stationId: resolvedId,
        previousStage,
        stage: nextStage,
      });
      discovery.refreshAndPublish(false);
    }

    return {
      ok: true,
      changed,
      stationId: resolvedId,
      previousStage,
      stage: nextStage,
      speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[nextStage],
      frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[nextStage],
    };
  };

  return {
    tick,
    handleAction,
    restoreRelayInternal,
  };
}
