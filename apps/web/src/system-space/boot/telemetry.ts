import { nearestRimPortInto, SYSTEM_SPACE_AU_M } from '@arcward/sim';
import { UNIVERSE_CHART_EVENT, type UniverseChartPanelDetail } from '@arcward/ui';
import {
  evaluateSystemSpaceJumpSequence,
  type SystemSpaceJumpSequenceStatus,
} from '../jump-sequence.ts';
import type { SystemSpaceRenderSnapshot, SystemSpaceSender } from '../render-bridge.ts';
import type { DiscoveredUniverseStore } from '../store.ts';
import {
  computeOrbitalBasisInto,
  computeRingCenterAndAxisInto,
  computeStarPosInto,
  computeStarVelInto,
  readPose,
  starOrbitDistanceForRing,
} from './kinematics.ts';
import {
  type AttachSystemSpaceOptions,
  isReducedMotion,
  SYSTEM_SPACE_RENDER_EVENT,
  type SystemSpaceAppHandle,
  type SystemSpaceBootState,
  type SystemSpaceOrbitalTelemetry,
  safeCall,
  safeDispatchEvent,
  TWO_PI,
} from './types.ts';
import { syncV3DialogStrip } from './ui.ts';

interface SystemSpaceTelemetryContext {
  readonly app: SystemSpaceAppHandle;
  readonly opts: AttachSystemSpaceOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly state: SystemSpaceBootState;
  readonly store: DiscoveredUniverseStore;
  readonly renderSender: SystemSpaceSender | null;
}

export interface SystemSpaceTelemetry {
  computeJumpSequence(): SystemSpaceJumpSequenceStatus;
  emitUi(openDialogOverride?: boolean): UniverseChartPanelDetail | null;
  getOrbitalTelemetry(): SystemSpaceOrbitalTelemetry;
}

export function createSystemSpaceTelemetry(
  tctx: SystemSpaceTelemetryContext,
): SystemSpaceTelemetry {
  const { app, opts, doc, win, state, store, renderSender } = tctx;

  function computeJumpSequence(): SystemSpaceJumpSequenceStatus {
    return evaluateSystemSpaceJumpSequence({
      spec: state.activeSpec,
      mode: state.mode,
      launchArcProgress: state.launchArcProgress,
      gateNearby: state.lastGateNearby,
      nearestPortDistM: state.lastDistToPortM,
      spinMatched: state.lastSpinMatched,
      envelope: state.craftEnvelope,
    });
  }

  function emitUi(openDialogOverride?: boolean): UniverseChartPanelDetail | null {
    if (state.stopped || !state.activeSpec) return null;
    const { pos, timeS } = readPose(app, state);
    state.shadowPhaseRad = computeStarPosInto(state.activeSpec, pos, timeS, state.camStarPosM);
    computeRingCenterAndAxisInto(state.activeSpec, timeS, state.ringCenterM, state.ringAxisDir);
    if (
      state.hasOrbitalStarState &&
      (state.mode === 'whole-ring-reveal' || state.mode === 'system-space')
    ) {
      state.camStarPosM[0] = state.orbitalPosM[0];
      state.camStarPosM[1] = state.orbitalPosM[1];
      state.camStarPosM[2] = state.orbitalPosM[2];
    }
    computeOrbitalBasisInto(
      state.camStarPosM,
      state.ringCenterM,
      state.ringAxisDir,
      state.orbitalLookYaw,
      state.orbitalLookPitch,
      state.camForward,
      state.camRight,
      state.camUp,
    );

    try {
      nearestRimPortInto(state.activeSpec, pos, state.nearestOut);
    } catch {
      state.nearestOut.port = null;
      state.nearestOut.distM = Number.POSITIVE_INFINITY;
    }
    const nearest = state.nearestOut.port;
    const nearestDistM = state.nearestOut.distM;
    const targetPort = state.activePort ?? nearest ?? state.ports[0] ?? null;
    if (targetPort) {
      computeStarPosInto(state.activeSpec, targetPort.pos, timeS, state.portStarPosM);
      computeStarVelInto(state.activeSpec, targetPort.pos, timeS, state.portStarVelMps);
      state.lastDistToPortM = Math.hypot(
        state.camStarPosM[0] - state.portStarPosM[0],
        state.camStarPosM[1] - state.portStarPosM[1],
        state.camStarPosM[2] - state.portStarPosM[2],
      );
      state.lastRelSpeedMps = state.hasOrbitalStarState
        ? Math.hypot(
            state.orbitalVelMps[0] - state.portStarVelMps[0],
            state.orbitalVelMps[1] - state.portStarVelMps[1],
            state.orbitalVelMps[2] - state.portStarVelMps[2],
          )
        : 0;
      const tolMps = Math.max(50, Math.abs(state.activeSpec.spinMps) * 0.02);
      state.lastSpinMatched = state.lastRelSpeedMps <= tolMps;
    } else {
      state.lastDistToPortM = Number.POSITIVE_INFINITY;
      state.lastRelSpeedMps = 0;
      state.lastSpinMatched = false;
    }

    const starOrbitM = starOrbitDistanceForRing(state.activeSpec);
    const rimSpinKms =
      Number.isFinite(state.activeSpec.spinMps) && state.activeSpec.spinMps >= 0
        ? Math.round((state.activeSpec.spinMps / 1_000) * 10) / 10
        : 0;
    const liveOrbitalSpeedKms =
      state.hasOrbitalStarState && state.mode === 'whole-ring-reveal'
        ? Math.round(
            (Math.hypot(state.orbitalVelMps[0], state.orbitalVelMps[1], state.orbitalVelMps[2]) /
              1_000) *
              10,
          ) / 10
        : rimSpinKms;
    const speedKms = state.mode === 'on-ring' ? 0 : liveOrbitalSpeedKms;
    const starRangeAu = Math.round((starOrbitM / SYSTEM_SPACE_AU_M) * 100) / 100;
    const gateNearby =
      Boolean(nearest?.hasBuildersGate) &&
      (state.mode !== 'on-ring' ||
        nearestDistM <= 50_000 ||
        state.activeSpec.condition === 'pristine');
    state.lastGateNearby = gateNearby || state.mode !== 'on-ring';

    const gateAngles: number[] = [];
    for (let i = 0; i < state.ports.length && gateAngles.length < 4; i++) {
      const p = state.ports[i];
      if (p?.hasBuildersGate) gateAngles.push(p.sNorm * TWO_PI);
    }

    const jumpSeq = computeJumpSequence();
    syncV3DialogStrip(state, doc, jumpSeq);

    const mirrorDeploy = jumpSeq.oneill.mirrorDeploy;
    const renderSnap: SystemSpaceRenderSnapshot = {
      active: state.mode !== 'on-ring',
      blendAlpha: state.blendAlpha,
      camStarPosM: [state.camStarPosM[0], state.camStarPosM[1], state.camStarPosM[2]],
      camForward: [state.camForward[0], state.camForward[1], state.camForward[2]],
      camRight: [state.camRight[0], state.camRight[1], state.camRight[2]],
      camUp: [state.camUp[0], state.camUp[1], state.camUp[2]],
      ringPos: pos,
      launchArcProgress: state.launchArcProgress,
      gateAnglesRad: gateAngles,
      shadowPhaseRad: state.shadowPhaseRad,
      mirrorDeploy,
      orbitalHandoffReady: jumpSeq.orbitalHandoffReady,
      ...(jumpSeq.craftRegime ? { craftRegime: jumpSeq.craftRegime } : {}),
      plumeClimbPhase: jumpSeq.plumePhase,
      gateApproach01: jumpSeq.gateApproach01,
      oneillBandPairs: jumpSeq.oneill.bandPairs,
      mirrorBankDeg: jumpSeq.oneill.mirrorBankDeg,
      axialZeroGRadiusM: jumpSeq.oneill.axialZeroGRadiusM,
    };
    safeCall(() => opts.onRenderSnapshot?.(renderSnap));
    renderSender?.send(state.activeRingKey, renderSnap, isReducedMotion(doc, win));
    safeDispatchEvent(doc, SYSTEM_SPACE_RENDER_EVENT, renderSnap);

    const effectiveStatusMessage =
      state.mode === 'on-ring' &&
      state.statusMessage === 'Ready at rim gate' &&
      jumpSeq.orbitalHandoffReady
        ? 'Orbital Handoff ready — launch from Rim Port for System Space'
        : state.statusMessage;

    const detail: UniverseChartPanelDetail = {
      active: true,
      ...(openDialogOverride !== undefined ? { openDialog: openDialogOverride } : {}),
      mode: state.mode,
      speedKms,
      starRangeAu,
      rimSpinKms,
      currentSystemId: state.activeSpec.name,
      currentSystemName: state.activeSpec.name,
      hasJumpDrive: true,
      gateNearby: state.lastGateNearby,
      systems: store.list(),
      statusMessage: effectiveStatusMessage,
    };
    safeDispatchEvent(doc, UNIVERSE_CHART_EVENT, detail);
    return detail;
  }

  function getOrbitalTelemetry(): SystemSpaceOrbitalTelemetry {
    const port = state.activePort ?? state.ports[0] ?? null;
    const jumpSeq = computeJumpSequence();
    const speedKms =
      state.hasOrbitalStarState && state.mode === 'whole-ring-reveal'
        ? Math.round(
            (Math.hypot(state.orbitalVelMps[0], state.orbitalVelMps[1], state.orbitalVelMps[2]) /
              1_000) *
              10,
          ) / 10
        : state.mode === 'on-ring'
          ? 0
          : Math.round(((state.activeSpec?.spinMps ?? 0) / 1_000) * 10) / 10;
    return {
      active: state.mode !== 'on-ring',
      portId: port?.id ?? null,
      portName: port?.name ?? null,
      distanceToPortM: state.lastDistToPortM,
      relativeSpeedMps: state.lastRelSpeedMps,
      spinMatched: state.lastSpinMatched,
      speedKms,
      mirrorDeploy: jumpSeq.oneill.mirrorDeploy,
      oneillBandPairs: jumpSeq.oneill.bandPairs,
      mirrorBankDeg: jumpSeq.oneill.mirrorBankDeg,
      orbitalHandoffReady: jumpSeq.orbitalHandoffReady,
      gateApproach01: jumpSeq.gateApproach01,
      plumePhase: jumpSeq.plumePhase,
      shipStarPosM: [state.camStarPosM[0], state.camStarPosM[1], state.camStarPosM[2]],
      shipStarVelMps: [state.orbitalVelMps[0], state.orbitalVelMps[1], state.orbitalVelMps[2]],
      camForward: [state.camForward[0], state.camForward[1], state.camForward[2]],
      camRight: [state.camRight[0], state.camRight[1], state.camRight[2]],
      camUp: [state.camUp[0], state.camUp[1], state.camUp[2]],
    };
  }

  return {
    computeJumpSequence,
    emitUi,
    getOrbitalTelemetry,
  };
}
