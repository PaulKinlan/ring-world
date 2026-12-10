// Deterministic sim-side autopilot & stuck-recovery controller (`move_to`, Lens 4 Phase 1A).
// Drives real `InputState` + smooth look steering through `@arcward/sim` physics (never teleports).
import {
  emptyInputState,
  type Ground,
  INPUT_BUTTONS,
  type InputState,
  type RingPos,
  type Water,
} from '@arcward/core';
import { wrapAngle } from '../core/look.ts';
import { wrapPos } from '../core/pos.ts';
import { stepWorld, TICK_HZ, TICK_S } from '../core/sim.ts';
import type { System, World } from '../core/types.ts';
import { getCraftState } from '../craft/state.ts';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { EYE_HEIGHT_M, isFiniteRingPos } from '../player/capsule.ts';
import { defaultGroundForRing } from '../player/system.ts';
import { activeWater, waterEnabled } from '../water/state.ts';
import { observeSurroundings, probeForwardStuckHint } from './observe.ts';
import { wrapAgentDeltaS } from './option-b.ts';
import {
  type AgentAutopilotConfig,
  type AgentAutopilotRunResult,
  type AgentAutopilotState,
  type AgentAutopilotStepResult,
  type AgentNavMode,
  type AgentStuckHint,
  DEFAULT_AUTOPILOT_MAX_DURATION_S,
  MAX_AUTOPILOT_DURATION_S,
} from './types.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

/** Maximum yaw turn rate (rad/s) for comfortable watching during autopilot steering. */
const MAX_YAW_RATE_RAD_S = 3.0;
/** Minimum net reduction in distance-to-target (m) expected per stuck-check window. */
const STUCK_MIN_PROGRESS_M = 0.5;
/** Ticks between progress checks at 60 Hz (2.0 s). */
const STUCK_CHECK_TICKS = 120;
/** Minimum escape displacement (m) from the stuck anchor before clearing recovery state. */
const RECOVERY_ESCAPE_M = 1.5;
/** Duration of tangent-sidestep recovery phases (0.75 s). */
const RECOVERY_TANGENT_TICKS = 45;
/** Duration of wider flank recovery phase (1.0 s). */
const RECOVERY_FLANK_TICKS = 60;

function safeDist2D(ds: number, du: number): number {
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return Number.POSITIVE_INFINITY;
  const sq = ds * ds + du * du;
  if (Number.isFinite(sq) && (sq > 0 || (ds === 0 && du === 0))) {
    return Math.sqrt(sq);
  }
  const ax = Math.abs(ds);
  const ay = Math.abs(du);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry);
}

function defaultArrivalRadius(mode: AgentNavMode): number {
  switch (mode) {
    case 'ship':
      return 60;
    case 'flycycle':
      return 15;
    case 'glide':
      return 20;
    default:
      return 2.5;
  }
}

function footPosFromWorld(world: World): RingPos {
  const craft = getCraftState(world);
  const C = world.ring?.circumferenceM ?? 64;
  const pos: RingPos = craft?.mounted
    ? { ts0: craft.pos.ts0, s: craft.pos.s, u: craft.pos.u, h: craft.pos.h }
    : {
        ts0: world.view.pos.ts0,
        s: world.view.pos.s,
        u: world.view.pos.u,
        h: world.view.pos.h - EYE_HEIGHT_M,
      };
  if (Number.isFinite(C) && C > 0) wrapPos(pos, C);
  return pos;
}

/** Creates a deterministic `AgentAutopilotState` targeting `config.target` relative to `world`. */
export function createAutopilotState(
  world: World,
  config: AgentAutopilotConfig,
): AgentAutopilotState {
  const safeConfig: Partial<AgentAutopilotConfig> =
    config && typeof config === 'object' ? config : {};
  const mode: AgentNavMode = safeConfig.mode ?? 'walk';
  const maxDurationS =
    safeConfig.maxDurationS !== undefined &&
    Number.isFinite(safeConfig.maxDurationS) &&
    safeConfig.maxDurationS > 0
      ? Math.min(MAX_AUTOPILOT_DURATION_S, safeConfig.maxDurationS)
      : DEFAULT_AUTOPILOT_MAX_DURATION_S;
  const maxTicks = Math.max(1, Math.round(maxDurationS * TICK_HZ));
  const arrivalRadiusM =
    safeConfig.arrivalRadiusM !== undefined &&
    Number.isFinite(safeConfig.arrivalRadiusM) &&
    safeConfig.arrivalRadiusM > 0
      ? safeConfig.arrivalRadiusM
      : defaultArrivalRadius(mode);
  const walkableMaxSlopeDeg =
    safeConfig.walkableMaxSlopeDeg !== undefined &&
    Number.isFinite(safeConfig.walkableMaxSlopeDeg) &&
    safeConfig.walkableMaxSlopeDeg > 0 &&
    safeConfig.walkableMaxSlopeDeg < 89
      ? safeConfig.walkableMaxSlopeDeg
      : 42;

  const startPos: RingPos =
    world?.ring && world?.view?.pos && isFiniteRingPos(world.view.pos)
      ? footPosFromWorld(world)
      : { ts0: 0, s: 0, u: 0, h: 0 };

  const C = world?.ring?.circumferenceM ?? 64;
  const W = world?.ring?.widthM ?? 0;
  const maxU = W > 2 * RIM_MARGIN_M ? W * 0.5 - RIM_MARGIN_M : 0;

  let targetPos: RingPos;
  if (safeConfig.target?.kind === 'bearing') {
    const bearingRad =
      (Number.isFinite(safeConfig.target.bearingDeg) ? safeConfig.target.bearingDeg : 0) *
      DEG_TO_RAD;
    const distM =
      Number.isFinite(safeConfig.target.distM) && safeConfig.target.distM > 0
        ? safeConfig.target.distM
        : 0;
    const rawU = startPos.u + Math.sin(bearingRad) * distM;
    targetPos = {
      ts0: startPos.ts0,
      s: startPos.s + Math.cos(bearingRad) * distM,
      u: maxU > 0 ? Math.max(-maxU, Math.min(maxU, rawU)) : rawU,
      h: startPos.h,
    };
  } else if (safeConfig.target?.kind === 'pos' && isFiniteRingPos(safeConfig.target.pos)) {
    const rawU = safeConfig.target.pos.u;
    targetPos = {
      ts0: safeConfig.target.pos.ts0,
      s: safeConfig.target.pos.s,
      u: maxU > 0 ? Math.max(-maxU, Math.min(maxU, rawU)) : rawU,
      h: safeConfig.target.pos.h,
    };
  } else {
    targetPos = { ...startPos };
  }
  if (Number.isFinite(C) && C > 0) wrapPos(targetPos, C);

  const valid =
    world != null &&
    world.ring != null &&
    world.view?.pos != null &&
    isFiniteRingPos(world.view.pos) &&
    Number.isFinite(C) &&
    C > 0;

  const initDistM =
    Number.isFinite(C) && C > 0
      ? safeDist2D(wrapAgentDeltaS(startPos, targetPos, C), targetPos.u - startPos.u)
      : 0;

  return {
    active: valid,
    targetPos,
    mode,
    ticksElapsed: 0,
    maxTicks,
    arrivalRadiusM,
    run: safeConfig.run ?? true,
    allowModeEscalation: safeConfig.allowModeEscalation ?? false,
    walkableMaxSlopeDeg,
    lastProgressPos: { ...startPos },
    bestDistM: Number.isFinite(initDistM) ? initDistM : 0,
    ticksSinceProgress: 0,
    recoveryPhase: 'none',
    recoveryTicks: 0,
    recoveryDir: 1,
    recoveryAttempts: 0,
    jumpPressCount: 0,
    totalDistanceM: 0,
  };
}

/**
 * Advances the autopilot steering controller by one tick `dtS`, computing real `InputState`
 * movement/jump commands and smooth look yaw/pitch targets without ever teleporting.
 */
export function stepAutopilot(
  world: World,
  state: AgentAutopilotState,
  dtS: number,
  groundOverride?: Ground | null,
  waterOverride?: Water | null,
): AgentAutopilotStepResult {
  const idleInput: InputState = emptyInputState();
  const emptyHint: AgentStuckHint = {
    blockedAhead: false,
    slopeDegAhead: 0,
    waterDepthAheadM: 0,
    suggest: null,
  };

  if (
    !state?.active ||
    !world?.ring ||
    !world.view?.pos ||
    !isFiniteRingPos(world.view.pos) ||
    !Number.isFinite(world.ring.circumferenceM) ||
    !(world.ring.circumferenceM > 0) ||
    !Number.isFinite(dtS) ||
    dtS <= 0
  ) {
    if (state) state.active = false;
    return {
      status: 'stuck',
      distanceRemainingM: 0,
      bearingDeg: 0,
      relBearingDeg: 0,
      input: idleInput,
      lookYawRad: world?.view?.yaw ?? 0,
      lookPitchRad: world?.view?.pitch ?? 0,
      recoveryActive: false,
      stuckHint: emptyHint,
    };
  }

  const ring = world.ring;
  const C = ring.circumferenceM;
  const curPos = footPosFromWorld(world);
  const curYaw = Number.isFinite(world.view.yaw) ? world.view.yaw : 0;

  const ds = wrapAgentDeltaS(curPos, state.targetPos, C);
  const du = state.targetPos.u - curPos.u;
  const distM = safeDist2D(ds, du);
  const targetYaw = Math.atan2(du, ds);
  const bearingDeg = (((targetYaw * RAD_TO_DEG) % 360) + 360) % 360;
  const relYaw = wrapAngle(targetYaw - curYaw);
  const relBearingDeg = Math.round(relYaw * RAD_TO_DEG * 10) / 10;

  let ground: Ground | null = groundOverride ?? null;
  if (!ground) {
    try {
      ground = defaultGroundForRing(ring);
    } catch {
      ground = null;
    }
  }
  const water: Water | null =
    waterOverride !== undefined ? waterOverride : waterEnabled(world) ? activeWater(world) : null;

  const stuckHint = probeForwardStuckHint(
    ring,
    curPos,
    targetYaw,
    ground,
    water,
    null,
    state.walkableMaxSlopeDeg,
  );

  // 1. Arrival check.
  if (distM <= state.arrivalRadiusM) {
    state.active = false;
    return {
      status: 'arrived',
      distanceRemainingM: Math.round(distM * 100) / 100,
      bearingDeg: Math.round(bearingDeg * 10) / 10,
      relBearingDeg,
      input: { ...idleInput, jumpPresses: state.jumpPressCount },
      lookYawRad: curYaw,
      lookPitchRad: 0,
      recoveryActive: false,
      stuckHint,
    };
  }

  // 2. Timeout check.
  state.ticksElapsed++;
  if (state.ticksElapsed > state.maxTicks) {
    state.active = false;
    return {
      status: 'timeout',
      distanceRemainingM: Math.round(distM * 100) / 100,
      bearingDeg: Math.round(bearingDeg * 10) / 10,
      relBearingDeg,
      input: { ...idleInput, jumpPresses: state.jumpPressCount },
      lookYawRad: curYaw,
      lookPitchRad: 0,
      recoveryActive: false,
      stuckHint,
    };
  }

  // 3. Progress tracking & multi-stage stuck recovery (resistant to pit/corner oscillation).
  state.ticksSinceProgress++;
  if (distM + STUCK_MIN_PROGRESS_M < state.bestDistM) {
    state.bestDistM = distM;
    state.lastProgressPos = { ...curPos };
    state.ticksSinceProgress = 0;
    if (state.recoveryPhase !== 'none') {
      state.recoveryPhase = 'none';
      state.recoveryTicks = 0;
    }
  } else if (state.recoveryPhase !== 'none') {
    state.recoveryTicks--;
    if (state.recoveryTicks <= 0) {
      // Evaluate whether the recovery maneuver broke cleanly away from the stuck anchor.
      const progDs = wrapAgentDeltaS(state.lastProgressPos, curPos, C);
      const progDu = curPos.u - state.lastProgressPos.u;
      const movedM = safeDist2D(progDs, progDu);
      if (movedM >= RECOVERY_ESCAPE_M && state.recoveryAttempts < 3) {
        state.lastProgressPos = { ...curPos };
        state.ticksSinceProgress = 0;
        state.recoveryPhase = 'none';
      } else if (state.recoveryPhase === 'tangent_a') {
        state.recoveryPhase = 'tangent_b';
        state.recoveryDir = state.recoveryDir === 1 ? -1 : 1;
        state.recoveryTicks = RECOVERY_TANGENT_TICKS;
        state.recoveryAttempts++;
        state.jumpPressCount++;
      } else if (state.recoveryPhase === 'tangent_b') {
        state.recoveryPhase = 'flank';
        state.recoveryTicks = RECOVERY_FLANK_TICKS;
        state.recoveryAttempts++;
        state.jumpPressCount++;
      } else {
        // Exhausted all 3 recovery phases cleanly without burning infinite turns.
        state.active = false;
        state.recoveryPhase = 'none';
        return {
          status: 'stuck',
          distanceRemainingM: Math.round(distM * 100) / 100,
          bearingDeg: Math.round(bearingDeg * 10) / 10,
          relBearingDeg,
          input: { ...idleInput, jumpPresses: state.jumpPressCount },
          lookYawRad: curYaw,
          lookPitchRad: 0,
          recoveryActive: false,
          stuckHint,
        };
      }
    }
  } else if (state.ticksSinceProgress >= STUCK_CHECK_TICKS) {
    const progDs = wrapAgentDeltaS(state.lastProgressPos, curPos, C);
    const progDu = curPos.u - state.lastProgressPos.u;
    const movedM = safeDist2D(progDs, progDu);
    if (distM > state.bestDistM - STUCK_MIN_PROGRESS_M) {
      if (state.recoveryAttempts >= 3) {
        state.active = false;
        return {
          status: 'stuck',
          distanceRemainingM: Math.round(distM * 100) / 100,
          bearingDeg: Math.round(bearingDeg * 10) / 10,
          relBearingDeg,
          input: { ...idleInput, jumpPresses: state.jumpPressCount },
          lookYawRad: curYaw,
          lookPitchRad: 0,
          recoveryActive: false,
          stuckHint,
        };
      }
      state.recoveryPhase = 'tangent_a';
      state.recoveryDir = stuckHint.suggest === 'sidestep_right' ? 1 : -1;
      state.recoveryTicks = RECOVERY_TANGENT_TICKS;
      state.recoveryAttempts++;
      state.jumpPressCount++;
    } else {
      state.totalDistanceM += movedM;
      state.bestDistM = Math.min(state.bestDistM, distM);
      state.lastProgressPos = { ...curPos };
      state.ticksSinceProgress = 0;
    }
  }

  // 4. Compute desired steering angle (with proactive lookahead tangent bias or recovery detour).
  let steerYaw = targetYaw;
  let wantJump = false;
  if (state.recoveryPhase === 'tangent_a' || state.recoveryPhase === 'tangent_b') {
    steerYaw = wrapAngle(targetYaw + state.recoveryDir * (Math.PI / 3));
    wantJump = state.recoveryTicks >= RECOVERY_TANGENT_TICKS - 3;
  } else if (state.recoveryPhase === 'flank') {
    steerYaw = wrapAngle(targetYaw + state.recoveryDir * ((95 * Math.PI) / 180));
    wantJump = state.recoveryTicks >= RECOVERY_FLANK_TICKS - 3;
  } else if (state.mode === 'walk' && stuckHint.blockedAhead) {
    if (stuckHint.suggest === 'sidestep_left') {
      steerYaw = wrapAngle(targetYaw - (35 * Math.PI) / 180);
    } else if (stuckHint.suggest === 'sidestep_right') {
      steerYaw = wrapAngle(targetYaw + (35 * Math.PI) / 180);
    } else if (stuckHint.suggest === 'jump') {
      wantJump = true;
      state.jumpPressCount++;
    }
  }

  // Smooth bounded yaw slew so camera motion is natural and comfortable.
  const yawErr = wrapAngle(steerYaw - curYaw);
  const maxStep = MAX_YAW_RATE_RAD_S * dtS;
  const clampedStep = Math.max(-maxStep, Math.min(maxStep, yawErr));
  const lookYawRad = wrapAngle(curYaw + clampedStep);

  // Express desired travel direction in the explorer's new facing frame.
  const travelErr = wrapAngle(steerYaw - lookYawRad);
  const slowFactor =
    state.mode === 'walk' && distM < state.arrivalRadiusM * 2
      ? Math.max(0.35, distM / (state.arrivalRadiusM * 2))
      : 1;
  const moveY = Math.cos(travelErr) * slowFactor;
  const moveX = Math.sin(travelErr) * slowFactor;

  let buttons = 0;
  if (state.run && distM > state.arrivalRadiusM * 2) {
    buttons |= INPUT_BUTTONS.run;
  }
  if (wantJump) {
    buttons |= INPUT_BUTTONS.jump;
  }

  const input: InputState = {
    ...emptyInputState(),
    moveX,
    moveY,
    buttons,
    jumpPresses: state.jumpPressCount,
  };

  return {
    status: 'moving',
    distanceRemainingM: Math.round(distM * 100) / 100,
    bearingDeg: Math.round(bearingDeg * 10) / 10,
    relBearingDeg,
    input,
    lookYawRad,
    lookPitchRad: 0,
    recoveryActive: state.recoveryPhase !== 'none',
    stuckHint,
  };
}

/**
 * Headless Remote MCP / test runner: drives `stepAutopilot` + `stepWorld` through real sim physics
 * until `'arrived'`, `'stuck'`, or `'timeout'`, returning the final pose and surroundings.
 */
export function runAutopilotSimulation(
  world: World,
  systems: readonly System[],
  config: AgentAutopilotConfig,
  dtS = TICK_S,
): AgentAutopilotRunResult {
  const safeConfig: Partial<AgentAutopilotConfig> =
    config && typeof config === 'object' ? config : {};
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : TICK_S;
  const state = createAutopilotState(world, safeConfig as AgentAutopilotConfig);
  const consumed = { x: 0, y: 0 };
  let lastResult = stepAutopilot(world, state, safeDt, safeConfig.ground, safeConfig.water);
  let ticksRun = 0;

  while (lastResult.status === 'moving') {
    world.view.yaw = lastResult.lookYawRad;
    world.view.pitch = lastResult.lookPitchRad;
    stepWorld(world, systems, lastResult.input, consumed, safeDt);
    ticksRun++;
    lastResult = stepAutopilot(world, state, safeDt, safeConfig.ground, safeConfig.water);
  }

  const surroundings = observeSurroundings(world, {
    ground: safeConfig.ground,
    water: safeConfig.water,
    walkableMaxSlopeDeg: state.walkableMaxSlopeDeg,
  });

  return {
    status: lastResult.status,
    ticksRun,
    elapsedSimS: Math.round(ticksRun * safeDt * 1_000) / 1_000,
    distanceRemainingM: lastResult.distanceRemainingM,
    finalPos: surroundings.pose.pos,
    recoveryAttempts: state.recoveryAttempts,
    surroundings,
  };
}
