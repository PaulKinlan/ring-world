import { floorMod, PROTOCOL_VERSION, type RingPos, type WorldAddress } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  nearestRimPortInto,
  type RimLaunchPort,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_RETURN_DURATION_S,
} from '@arcward/sim';
import type { UniverseChartPanelDetail } from '@arcward/ui';
import type { AppRingUpdate } from '../../app.ts';
import { resolvePreservedTerrainVersion } from '../../world.ts';
import type { SystemSpaceAudioBridge } from '../audio.ts';
import type { SystemSpaceSender } from '../render-bridge.ts';
import type { DiscoveredUniverseStore } from '../store.ts';
import {
  clearOrbitalControls,
  computeRingCenterAndAxisInto,
  computeSafeInterRingSpawn,
  computeStarPosInto,
  computeStarVelInto,
  readPose,
  smootherstep01,
  syncKeyboardOrbitalControls,
} from './kinematics.ts';
import type { SystemSpaceTelemetry } from './telemetry.ts';
import {
  SYSTEM_SPACE_STEP_S,
  type SystemSpaceAppHandle,
  type SystemSpaceBootState,
  type SystemSpaceOrbitalInput,
  safeRimPorts,
  safeRingKey,
  TWO_PI,
} from './types.ts';

interface SystemSpaceFlightContext {
  readonly app: SystemSpaceAppHandle;
  readonly nowMs: () => number;
  readonly state: SystemSpaceBootState;
  readonly store: DiscoveredUniverseStore;
  readonly renderSender: SystemSpaceSender | null;
  readonly audioBridge: SystemSpaceAudioBridge;
  readonly telemetry: SystemSpaceTelemetry;
}

export interface SystemSpaceFlightHelpers {
  restorePreLaunchMode(): void;
  stopLoop(): void;
  stepFlight(dtS: number): UniverseChartPanelDetail | null;
  launchFromRimPort(portId?: string): boolean;
  returnToRimPort(portId?: string): boolean;
  selectPort(portId: string): boolean;
  setOrbitalControls(patch: Partial<SystemSpaceOrbitalInput>): void;
  jumpToSystem(systemId: string, method?: 'gate' | 'jump-drive'): boolean;
}

export function createSystemSpaceFlight(fctx: SystemSpaceFlightContext): SystemSpaceFlightHelpers {
  const { app, nowMs, state, store, renderSender, audioBridge, telemetry } = fctx;

  const safeNowMs = (): number => {
    try {
      const t = nowMs();
      return typeof t === 'number' && Number.isFinite(t) ? t : Number.NaN;
    } catch {
      return Number.NaN;
    }
  };

  function restorePreLaunchMode(): void {
    if (state.preLaunchMode === null) return;
    const target = state.preLaunchMode;
    state.preLaunchMode = null;
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: target });
  }

  function stopLoop(): void {
    if (state.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(state.rafId);
    }
    state.rafId = 0;
  }

  function stepFlight(dtS: number): UniverseChartPanelDetail | null {
    if (state.stopped || !state.activeSpec || state.mode === 'on-ring') return telemetry.emitUi();
    const port = state.activePort ?? state.ports[0] ?? null;
    if (!port) {
      state.mode = 'on-ring';
      restorePreLaunchMode();
      stopLoop();
      return telemetry.emitUi();
    }

    const step = Number.isFinite(dtS) && dtS > 0 ? Math.min(0.25, dtS) : SYSTEM_SPACE_STEP_S;
    state.phaseElapsedS += step;

    if (state.mode === 'rim-launch') {
      const t = Math.min(
        1,
        phaseProgressRatio(state.phaseElapsedS, SYSTEM_SPACE_LAUNCH_DURATION_S),
      );
      const smooth = smootherstep01(t);
      state.launchArcProgress = smooth;
      state.blendAlpha = smooth;
      const sideSign = port.rimSide === 'north' ? 1 : -1;
      const isClosedCylinder = state.activeSpec.ends === 'caps';
      const axialLift = isClosedCylinder
        ? sideSign * Math.max(2_500, state.activeSpec.widthM * 0.35) * smooth
        : sideSign * Math.max(12_000, state.activeSpec.widthM * 0.25) * smooth;
      const radialOut = isClosedCylinder
        ? Math.max(2_500, state.activeSpec.radiusM * 1.8) * smooth
        : Math.max(25_000, state.activeSpec.radiusM * 0.12) * smooth;
      const launchPos: RingPos = {
        ts0: port.pos.ts0,
        s: port.pos.s,
        u: port.pos.u + axialLift,
        h: port.pos.h - radialOut,
      };
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: launchPos,
        look: [0, -0.35 * smooth],
      });
      if (t >= 1) {
        const { timeS } = readPose(app, state);
        computeStarPosInto(state.activeSpec, launchPos, timeS, state.orbitalPosM);
        computeStarVelInto(state.activeSpec, port.pos, timeS, state.orbitalVelMps);
        state.hasOrbitalStarState = true;
        state.orbitalLookYaw = 0;
        state.orbitalLookPitch = -0.18;
        state.mode = 'whole-ring-reveal';
        state.phaseElapsedS = 0;
        state.statusMessage = `Spin departure stabilized (${Math.round(state.activeSpec.spinMps / 1_000)} km/s) · WASD/Space/Shift to fly`;
        obs.event('web.system-space.reveal', { ring: state.activeSpec.name, portId: port.id });
      }
    } else if (state.mode === 'whole-ring-reveal') {
      state.currentSimTimeS += step;
      syncKeyboardOrbitalControls(state);
      computeRingCenterAndAxisInto(
        state.activeSpec,
        state.currentSimTimeS,
        state.ringCenterM,
        state.ringAxisDir,
      );
      const dx = state.orbitalPosM[0] - state.ringCenterM[0];
      const dy = state.orbitalPosM[1] - state.ringCenterM[1];
      const dz = state.orbitalPosM[2] - state.ringCenterM[2];
      const dLen = Math.hypot(dx, dy, dz) || 1;
      const rHatX = dx / dLen;
      const rHatY = dy / dLen;
      const rHatZ = dz / dLen;
      const axX = state.ringAxisDir[0];
      const axY = state.ringAxisDir[1];
      const axZ = state.ringAxisDir[2];
      let tHatX = axY * rHatZ - axZ * rHatY;
      let tHatY = axZ * rHatX - axX * rHatZ;
      let tHatZ = axX * rHatY - axY * rHatX;
      const tLen = Math.hypot(tHatX, tHatY, tHatZ) || 1;
      tHatX /= tLen;
      tHatY /= tLen;
      tHatZ /= tLen;

      const safeSpinMps = Number.isFinite(state.activeSpec.spinMps) ? state.activeSpec.spinMps : 0;
      const safeRadiusM =
        Number.isFinite(state.activeSpec.radiusM) && state.activeSpec.radiusM > 0
          ? state.activeSpec.radiusM
          : 1;
      const accelMps2 =
        Math.max(Math.abs(safeSpinMps) * 0.25, safeRadiusM * 0.04) *
        (state.orbitalControls.boost ? 4 : 1);

      if (
        state.orbitalControls.forward !== 0 ||
        state.orbitalControls.strafe !== 0 ||
        state.orbitalControls.up !== 0
      ) {
        state.orbitalVelMps[0] +=
          (state.orbitalControls.forward * tHatX +
            state.orbitalControls.strafe * rHatX +
            state.orbitalControls.up * axX) *
          accelMps2 *
          step;
        state.orbitalVelMps[1] +=
          (state.orbitalControls.forward * tHatY +
            state.orbitalControls.strafe * rHatY +
            state.orbitalControls.up * axY) *
          accelMps2 *
          step;
        state.orbitalVelMps[2] +=
          (state.orbitalControls.forward * tHatZ +
            state.orbitalControls.strafe * rHatZ +
            state.orbitalControls.up * axZ) *
          accelMps2 *
          step;
      }

      if (state.orbitalControls.brake) {
        const damp = Math.exp(-3.5 * step);
        state.orbitalVelMps[0] *= damp;
        state.orbitalVelMps[1] *= damp;
        state.orbitalVelMps[2] *= damp;
      }

      if (state.orbitalControls.matchRingSpin) {
        computeStarVelInto(state.activeSpec, port.pos, state.currentSimTimeS, state.portStarVelMps);
        const blend = 1 - Math.exp(-4.0 * step);
        state.orbitalVelMps[0] += (state.portStarVelMps[0] - state.orbitalVelMps[0]) * blend;
        state.orbitalVelMps[1] += (state.portStarVelMps[1] - state.orbitalVelMps[1]) * blend;
        state.orbitalVelMps[2] += (state.portStarVelMps[2] - state.orbitalVelMps[2]) * blend;
      }

      state.orbitalPosM[0] += state.orbitalVelMps[0] * step;
      state.orbitalPosM[1] += state.orbitalVelMps[1] * step;
      state.orbitalPosM[2] += state.orbitalVelMps[2] * step;

      if (state.orbitalControls.yawRate !== 0) {
        state.orbitalLookYaw = floorMod(
          state.orbitalLookYaw + state.orbitalControls.yawRate * 1.1 * step,
          TWO_PI,
        );
      }
      if (state.orbitalControls.pitchRate !== 0) {
        state.orbitalLookPitch = Math.max(
          -1.4,
          Math.min(1.4, state.orbitalLookPitch + state.orbitalControls.pitchRate * 0.9 * step),
        );
      }
      state.blendAlpha = 1;
      state.launchArcProgress = 1;
    } else if (state.mode === 'system-space') {
      const t = Math.min(1, state.phaseElapsedS / SYSTEM_SPACE_RETURN_DURATION_S);
      const smooth = smootherstep01(t);
      state.launchArcProgress = 1 - smooth;
      state.blendAlpha = 1 - smooth;
      if (state.hasOrbitalStarState) {
        const { timeS } = readPose(app, state);
        computeStarPosInto(state.activeSpec, port.dockPos, timeS, state.portStarPosM);
        computeStarVelInto(state.activeSpec, port.dockPos, timeS, state.portStarVelMps);
        state.orbitalPosM[0] =
          state.returnStartPosM[0] + (state.portStarPosM[0] - state.returnStartPosM[0]) * smooth;
        state.orbitalPosM[1] =
          state.returnStartPosM[1] + (state.portStarPosM[1] - state.returnStartPosM[1]) * smooth;
        state.orbitalPosM[2] =
          state.returnStartPosM[2] + (state.portStarPosM[2] - state.returnStartPosM[2]) * smooth;
        state.orbitalVelMps[0] += (state.portStarVelMps[0] - state.orbitalVelMps[0]) * smooth;
        state.orbitalVelMps[1] += (state.portStarVelMps[1] - state.orbitalVelMps[1]) * smooth;
        state.orbitalVelMps[2] += (state.portStarVelMps[2] - state.orbitalVelMps[2]) * smooth;
      }
      if (t >= 1) {
        state.mode = 'on-ring';
        state.phaseElapsedS = 0;
        state.blendAlpha = 0;
        state.launchArcProgress = 0;
        state.hasOrbitalStarState = false;
        clearOrbitalControls(state);
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: { ...port.dockPos },
          look: [0, 0],
        });
        restorePreLaunchMode();
        audioBridge.triggerDockSeal();
        state.statusMessage = `Docked safely at ${port.name}`;
        obs.event('web.system-space.dock', { portId: port.id });
        stopLoop();
      }
    }

    const phaseProgress =
      state.mode === 'rim-launch'
        ? Math.min(1, state.phaseElapsedS / SYSTEM_SPACE_LAUNCH_DURATION_S)
        : state.mode === 'system-space'
          ? Math.min(1, state.phaseElapsedS / SYSTEM_SPACE_RETURN_DURATION_S)
          : state.mode === 'whole-ring-reveal'
            ? 1
            : 0;
    audioBridge.sync({
      mode: state.mode,
      phaseProgress,
      spec: state.activeSpec,
    });

    return telemetry.emitUi();
  }

  function startLoop(): void {
    stopLoop();
    if (typeof requestAnimationFrame !== 'function') return;
    const initialNow = safeNowMs();
    state.lastFrameMs = Number.isFinite(initialNow) ? initialNow : 0;
    const tick = (): void => {
      if (
        state.stopped ||
        (state.mode !== 'rim-launch' &&
          state.mode !== 'whole-ring-reveal' &&
          state.mode !== 'system-space')
      ) {
        state.rafId = 0;
        return;
      }
      const now = safeNowMs();
      let dt = SYSTEM_SPACE_STEP_S;
      if (Number.isFinite(now)) {
        if (Number.isFinite(state.lastFrameMs) && now > state.lastFrameMs) {
          dt = Math.max(0.001, (now - state.lastFrameMs) * 0.001);
        }
        state.lastFrameMs = now;
      }
      stepFlight(dt);
      if (
        state.mode === 'rim-launch' ||
        state.mode === 'whole-ring-reveal' ||
        state.mode === 'system-space'
      ) {
        state.rafId = requestAnimationFrame(tick);
      } else {
        state.rafId = 0;
      }
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function findPortById(portId: string | undefined): RimLaunchPort | null {
    if (!portId) return null;
    for (let i = 0; i < state.ports.length; i++) {
      const p = state.ports[i];
      if (p && p.id === portId) return p;
    }
    return null;
  }

  function selectPort(portId: string): boolean {
    if (state.stopped || !state.activeSpec) return false;
    const found = findPortById(portId);
    if (!found) return false;
    state.activePort = found;
    state.statusMessage = `Targeted ${found.name}`;
    telemetry.emitUi();
    return true;
  }

  function launchFromRimPort(portId?: string): boolean {
    if (state.stopped || !state.activeSpec) return false;
    const explicit = findPortById(portId);
    let chosen: RimLaunchPort | null = explicit;
    if (!chosen) {
      const { pos } = readPose(app, state);
      try {
        nearestRimPortInto(state.activeSpec, pos, state.nearestOut);
      } catch {
        state.nearestOut.port = null;
      }
      chosen = state.nearestOut.port ?? state.ports[0] ?? null;
    }
    state.activePort = chosen;
    if (!state.activePort) return false;
    if (state.mode === 'on-ring' && state.preLaunchMode === null) {
      const curMode = app.readCurrentView?.()?.mode;
      state.preLaunchMode = curMode === 'fly' ? 'fly' : 'walk';
    }
    clearOrbitalControls(state);
    state.hasOrbitalStarState = false;
    state.orbitalLookYaw = 0;
    state.orbitalLookPitch = 0;
    state.mode = 'rim-launch';
    state.phaseElapsedS = 0;
    state.launchArcProgress = 0;
    state.statusMessage = `Launching along rim spin (${state.activePort.name})`;
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: { ...state.activePort.pos },
      look: [0, 0.1],
    });
    obs.event('web.system-space.launch', { portId: state.activePort.id });
    audioBridge.triggerLaunch();
    audioBridge.sync({ mode: state.mode, phaseProgress: 0, spec: state.activeSpec });
    startLoop();
    telemetry.emitUi();
    return true;
  }

  function returnToRimPort(portId?: string): boolean {
    if (state.stopped || !state.activeSpec || state.mode === 'on-ring') return false;
    const chosen = findPortById(portId) ?? state.activePort ?? state.ports[0] ?? null;
    if (!chosen) return false;
    state.activePort = chosen;
    clearOrbitalControls(state);
    if (state.hasOrbitalStarState) {
      state.returnStartPosM[0] = state.orbitalPosM[0];
      state.returnStartPosM[1] = state.orbitalPosM[1];
      state.returnStartPosM[2] = state.orbitalPosM[2];
    }
    state.mode = 'system-space';
    state.phaseElapsedS = 0;
    state.statusMessage = `Matching rim velocity for return to ${state.activePort.name}`;
    obs.event('web.system-space.return', { portId: state.activePort.id });
    audioBridge.sync({ mode: state.mode, phaseProgress: 0, spec: state.activeSpec });
    startLoop();
    telemetry.emitUi();
    return true;
  }

  function setOrbitalControls(patch: Partial<SystemSpaceOrbitalInput>): void {
    if (state.stopped) return;
    if (patch.forward !== undefined && Number.isFinite(patch.forward)) {
      state.orbitalControls.forward = Math.max(-1, Math.min(1, patch.forward));
    }
    if (patch.strafe !== undefined && Number.isFinite(patch.strafe)) {
      state.orbitalControls.strafe = Math.max(-1, Math.min(1, patch.strafe));
    }
    if (patch.up !== undefined && Number.isFinite(patch.up)) {
      state.orbitalControls.up = Math.max(-1, Math.min(1, patch.up));
    }
    if (patch.yawRate !== undefined && Number.isFinite(patch.yawRate)) {
      state.orbitalControls.yawRate = Math.max(-1, Math.min(1, patch.yawRate));
    }
    if (patch.pitchRate !== undefined && Number.isFinite(patch.pitchRate)) {
      state.orbitalControls.pitchRate = Math.max(-1, Math.min(1, patch.pitchRate));
    }
    if (patch.boost !== undefined) state.orbitalControls.boost = Boolean(patch.boost);
    if (patch.brake !== undefined) state.orbitalControls.brake = Boolean(patch.brake);
    if (patch.matchRingSpin !== undefined) {
      state.orbitalControls.matchRingSpin = Boolean(patch.matchRingSpin);
    }
  }

  function jumpToSystem(systemId: string, method: 'gate' | 'jump-drive' = 'gate'): boolean {
    if (state.stopped || !state.activeSpec) return false;
    const entry = store.find(systemId);
    if (!entry) return false;

    const terrainVersion = resolvePreservedTerrainVersion(state.activeSpec);
    let generated: ReturnType<typeof ringSpecFromName>;
    try {
      generated = ringSpecFromName(
        entry.id,
        { ringClass: entry.ringClass },
        terrainVersion === 2 ? { terrainVersion: 2 } : undefined,
      );
    } catch {
      return false;
    }
    store.registerRing(generated.spec);
    const nextAddress: WorldAddress = {
      ring: generated.spec.name,
      overrides: generated.corrected,
      flags: [...app.flags],
    };

    state.statusMessage =
      method === 'gate'
        ? `Builders' Gate transit -> ${entry.name}`
        : `Jump drive spin-entry -> ${entry.name}`;
    obs.event('web.system-space.jump', { target: entry.id, method });
    audioBridge.triggerGateJump(method);

    if (app.updateRing) {
      const nextUpdate: AppRingUpdate = {
        spec: generated.spec,
        address: nextAddress,
        spawn: computeSafeInterRingSpawn(generated.spec),
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: state.activeSpec.ringClass,
        toClass: generated.spec.ringClass,
        keepView: false,
      };
      app.updateRing(nextUpdate);
    } else {
      stopLoop();
      clearOrbitalControls(state);
      state.hasOrbitalStarState = false;
      const prevRingKey = state.activeRingKey;
      if (prevRingKey) renderSender?.clear(prevRingKey);
      if (state.mode !== 'on-ring') restorePreLaunchMode();
      else state.preLaunchMode = null;
      state.activeSpec = generated.spec;
      state.activeRingKey = safeRingKey(state.activeSpec);
      state.ports = safeRimPorts(state.activeSpec);
      state.activePort = null;
      state.craftEnvelope = null;
      state.mode = 'on-ring';
      state.phaseElapsedS = 0;
      state.blendAlpha = 0;
      state.launchArcProgress = 0;
      audioBridge.onRingSwap(state.activeSpec);
    }
    state.dialogOpen = false;
    telemetry.emitUi(false);
    return true;
  }

  return {
    restorePreLaunchMode,
    stopLoop,
    stepFlight,
    launchFromRimPort,
    returnToRimPort,
    selectPort,
    setOrbitalControls,
    jumpToSystem,
  };
}

function phaseProgressRatio(elapsedS: number, durationS: number): number {
  return elapsedS / durationS;
}
