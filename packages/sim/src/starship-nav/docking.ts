// Zero-allocation Starship Approach-Funnel Guidance, Automatic Wave-Off, Wind-Drift Compensated
// Auto-Flare Touchdown & Instant Boost-Launch Computer (`packages/sim/src/starship-nav/docking.ts`).
import { deltaPosS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import {
  defaultStarshipPadGroundSampler,
  discoverNearestStarshipPadInto,
  evaluateStarshipPadCellInto,
  starshipPadSeedToU32,
} from './pads.ts';
import {
  copyStarshipLandingPadInto,
  createEmptyStarshipLandingPad,
  STARSHIP_FLARE_MAX_BANK_RAD,
  STARSHIP_FLARE_MAX_SPEED_MPS,
  STARSHIP_FLARE_REDUCED_MAX_SPEED_MPS,
  STARSHIP_FUNNEL_MAX_BANK_RAD,
  STARSHIP_FUNNEL_MAX_SPEED_MPS,
  STARSHIP_GLIDESLOPE_TAN,
  STARSHIP_LAUNCH_BOOST_DURATION_S,
  STARSHIP_LAUNCH_REACQUIRE_COOLDOWN_S,
  STARSHIP_PAD_APPROACH_RANGE_M,
  STARSHIP_PAD_CELL_M,
  STARSHIP_PAD_MIN_GROUND_H_M,
  STARSHIP_PAD_UNDERGROUND_MARGIN_M,
  STARSHIP_PAD_UNLOCK_RANGE_M,
  STARSHIP_TOUCHDOWN_AGL_M,
  STARSHIP_TOUCHDOWN_MAX_SINK_MPS,
  type StarshipDockingInput,
  type StarshipDockingState,
  type StarshipDockingStepResult,
  type StarshipLandingPad,
  type StarshipPadGroundSampler,
  type StarshipWaveOffReason,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const MAX_WIND_COMP_MPS = 28;

function sanitizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  if (!Number.isFinite(fromRad) || !Number.isFinite(toRad)) return 0;
  return sanitizeZero(floorMod(toRad - fromRad + Math.PI, TWO_PI) - Math.PI);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return Boolean(
    pos &&
      typeof pos === 'object' &&
      Number.isFinite(pos.ts0) &&
      Number.isFinite(pos.s) &&
      Number.isFinite(pos.u) &&
      Number.isFinite(pos.h),
  );
}

function safeGroundHeight(ring: RingSpec, pos: RingPos, sampler: StarshipPadGroundSampler): number {
  try {
    const h = sampler(ring, pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

function resetResultOutputs(out: StarshipDockingStepResult): void {
  out.deltaSM = 0;
  out.deltaUM = 0;
  out.aglDeckM = 0;
  out.horizDistM = 0;
  out.dist3dM = 0;
  out.bearingToPadRad = 0;
  out.relativeBearingRad = 0;
  out.lateralErrorM = 0;
  out.targetGlideslopeAglM = 0;
  out.verticalErrorM = 0;
  out.inFunnel = false;
  out.approachFactor01 = 0;
  out.cmdVerticalSpeedMps = 0;
  out.cmdVelSMps = 0;
  out.cmdVelUMps = 0;
  out.windCompSMps = 0;
  out.windCompUMps = 0;
  out.cmdYawRateRadps = 0;
  out.cmdPitchRateRadps = 0;
  out.cmdRollRateRadps = 0;
  out.cmdThrottle01 = 0;
  out.launchBoostThrustMps2 = 0;
  out.waveOffTriggered = false;
  out.waveOffReason = 'none';
  out.touchdownJustNow = false;
  out.launchJustNow = false;
  out.launchReady = false;
  out.dockedDurationS = 0;
}

/** Allocates reusable pre-initialized `StarshipDockingState` (zero allocations per tick thereafter). */
export function createStarshipDockingState(): StarshipDockingState {
  return {
    phase: 'out-of-range',
    hasLockedPad: false,
    lockedPad: createEmptyStarshipLandingPad(),
    phaseElapsedS: 0,
    dockedDurationS: 0,
    launchBoostTimerS: 0,
    reacquireCooldownS: 0,
    lastLaunchedCellS: 0,
    lastLaunchedCellU: 0,
    hasLastLaunchedCell: false,
    lastWaveOffReason: 'none',
    totalTouchdowns: 0,
    totalLaunches: 0,
    totalWaveOffs: 0,
  };
}

/** Resets docking state cleanly (e.g., on ring change or teleport) without allocating. */
export function resetStarshipDockingState(state: StarshipDockingState): void {
  state.phase = 'out-of-range';
  state.hasLockedPad = false;
  state.lockedPad.valid = false;
  state.phaseElapsedS = 0;
  state.dockedDurationS = 0;
  state.launchBoostTimerS = 0;
  state.reacquireCooldownS = 0;
  state.hasLastLaunchedCell = false;
  state.lastWaveOffReason = 'none';
}

// Module-private scratch pad for zero-alloc re-validation of the locked pad.
const scratchRevalidatePad: StarshipLandingPad = createEmptyStarshipLandingPad();

function triggerWaveOff(
  state: StarshipDockingState,
  reason: StarshipWaveOffReason,
  releaseLock: boolean,
  pitchRad: number,
  bankRad: number,
  reducedMotion: boolean,
  out: StarshipDockingStepResult,
): void {
  state.totalWaveOffs += 1;
  state.lastWaveOffReason = reason;
  state.phaseElapsedS = 0;
  if (releaseLock) {
    state.hasLockedPad = false;
    state.lockedPad.valid = false;
    state.phase = 'out-of-range';
  } else {
    state.phase = 'acquiring';
  }
  const rateMax = reducedMotion ? 0.85 : 1.8;
  out.waveOffTriggered = true;
  out.waveOffReason = reason;
  out.cmdVerticalSpeedMps = reducedMotion ? 8.0 : 12.0;
  out.cmdPitchRateRadps = sanitizeZero(clamp((0.18 - pitchRad) * 2.4, -rateMax, rateMax));
  out.cmdRollRateRadps = sanitizeZero(clamp(-bankRad * 3.0, -rateMax, rateMax));
  out.cmdThrottle01 = 0.85;
}

/**
 * Pure zero-allocation tick for the No Man's Sky Starship Landing-Pad Lock-On, Approach-Funnel
 * Guidance, Automatic Wave-Off, Wind-Compensated Auto-Flare & Instant Boost-Launch Computer.
 * Populates `resultOut` in-place and returns `resultOut`.
 */
export function stepStarshipDockingInto(
  state: StarshipDockingState,
  ring: RingSpec | null | undefined,
  input: StarshipDockingInput | null | undefined,
  resultOut: StarshipDockingStepResult,
  groundSampler: StarshipPadGroundSampler = defaultStarshipPadGroundSampler,
): StarshipDockingStepResult {
  resetResultOutputs(resultOut);

  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !input ||
    !isFinitePos(input.pos)
  ) {
    resultOut.phase = state.phase;
    resultOut.hasLockedPad = state.hasLockedPad;
    if (state.hasLockedPad) {
      copyStarshipLandingPadInto(state.lockedPad, resultOut.lockedPad);
    } else {
      resultOut.lockedPad.valid = false;
    }
    return resultOut;
  }

  const C = ring.circumferenceM;
  const pos = input.pos;
  const dtS = Number.isFinite(input.dtS) && input.dtS > 0 ? Math.min(0.5, input.dtS) : 0;
  const yawRad = Number.isFinite(input.yawRad) ? (input.yawRad as number) : 0;
  const pitchRad = Number.isFinite(input.pitchRad) ? (input.pitchRad as number) : 0;
  const bankRad = Number.isFinite(input.bankRad) ? (input.bankRad as number) : 0;
  const speedMps =
    Number.isFinite(input.speedMps) && (input.speedMps as number) >= 0
      ? (input.speedMps as number)
      : 0;
  const verticalSpeedMps = Number.isFinite(input.verticalSpeedMps)
    ? (input.verticalSpeedMps as number)
    : 0;
  const windSMps = Number.isFinite(input.windSMps) ? (input.windSMps as number) : 0;
  const windUMps = Number.isFinite(input.windUMps) ? (input.windUMps as number) : 0;
  const engageLanding = input.engageLanding !== false;
  const requestLaunch = input.requestLaunch === true;
  const requestAbort = input.requestAbort === true;
  const padObstructed = input.padObstructed === true;
  const reducedMotion = input.reducedMotion === true;
  const maxRangeM =
    Number.isFinite(input.maxRangeM) && (input.maxRangeM as number) > 0
      ? Math.min(2_600, input.maxRangeM as number)
      : STARSHIP_PAD_APPROACH_RANGE_M;
  const unlockRangeM = Math.max(maxRangeM + 70, STARSHIP_PAD_UNLOCK_RANGE_M);

  // Advance timers.
  state.phaseElapsedS += dtS;
  if (state.reacquireCooldownS > 0) {
    state.reacquireCooldownS = Math.max(0, state.reacquireCooldownS - dtS);
    if (state.reacquireCooldownS === 0) {
      state.hasLastLaunchedCell = false;
    }
  }

  // 1. Handle active `launch-boost` departure phase first.
  if (state.phase === 'launch-boost') {
    state.launchBoostTimerS += dtS;
    const rateMax = reducedMotion ? 0.9 : 2.1;
    const targetPitch = reducedMotion ? 0.22 : 0.36;
    const targetClimb = reducedMotion ? 26.0 : 42.0;
    const boostThrust = reducedMotion ? 18.0 : 32.0;

    resultOut.cmdVerticalSpeedMps = targetClimb;
    resultOut.cmdVelSMps = sanitizeZero(Math.cos(yawRad) * (reducedMotion ? 32 : 52));
    resultOut.cmdVelUMps = sanitizeZero(Math.sin(yawRad) * (reducedMotion ? 32 : 52));
    resultOut.cmdPitchRateRadps = sanitizeZero(
      clamp((targetPitch - pitchRad) * 3.0, -rateMax, rateMax),
    );
    resultOut.cmdRollRateRadps = sanitizeZero(clamp(-bankRad * 3.5, -rateMax, rateMax));
    resultOut.cmdThrottle01 = 1.0;
    resultOut.launchBoostThrustMps2 = boostThrust;

    let aglLaunch = 0;
    if (state.hasLockedPad) {
      aglLaunch = pos.h - state.lockedPad.deckH;
      resultOut.aglDeckM = sanitizeZero(aglLaunch);
    }

    if (
      state.launchBoostTimerS >= STARSHIP_LAUNCH_BOOST_DURATION_S ||
      (state.hasLockedPad && aglLaunch >= 48)
    ) {
      state.phase = 'out-of-range';
      state.hasLockedPad = false;
      state.lockedPad.valid = false;
      state.phaseElapsedS = 0;
      state.launchBoostTimerS = 0;
    }

    resultOut.phase = state.phase;
    resultOut.hasLockedPad = state.hasLockedPad;
    if (state.hasLockedPad) {
      copyStarshipLandingPadInto(state.lockedPad, resultOut.lockedPad);
    } else {
      resultOut.lockedPad.valid = false;
    }
    return resultOut;
  }

  // 2. Handle `docked` state & instant boost-launch release!
  if (state.phase === 'docked' && state.hasLockedPad) {
    state.dockedDurationS += dtS;
    if (requestLaunch) {
      state.phase = 'launch-boost';
      state.phaseElapsedS = 0;
      state.launchBoostTimerS = 0;
      state.reacquireCooldownS = STARSHIP_LAUNCH_REACQUIRE_COOLDOWN_S;
      state.lastLaunchedCellS = state.lockedPad.cellS;
      state.lastLaunchedCellU = state.lockedPad.cellU;
      state.hasLastLaunchedCell = true;
      state.totalLaunches += 1;

      const rateMax = reducedMotion ? 0.9 : 2.1;
      const targetPitch = reducedMotion ? 0.22 : 0.36;
      resultOut.launchJustNow = true;
      resultOut.cmdVerticalSpeedMps = reducedMotion ? 26.0 : 42.0;
      resultOut.cmdVelSMps = sanitizeZero(Math.cos(yawRad) * (reducedMotion ? 32 : 52));
      resultOut.cmdVelUMps = sanitizeZero(Math.sin(yawRad) * (reducedMotion ? 32 : 52));
      resultOut.cmdPitchRateRadps = sanitizeZero(
        clamp((targetPitch - pitchRad) * 3.0, -rateMax, rateMax),
      );
      resultOut.cmdRollRateRadps = sanitizeZero(clamp(-bankRad * 3.5, -rateMax, rateMax));
      resultOut.cmdThrottle01 = 1.0;
      resultOut.launchBoostThrustMps2 = reducedMotion ? 18.0 : 32.0;
      resultOut.phase = 'launch-boost';
      resultOut.hasLockedPad = true;
      copyStarshipLandingPadInto(state.lockedPad, resultOut.lockedPad);
      return resultOut;
    }

    // Remain cleanly seated & level on the pad deck.
    resultOut.phase = 'docked';
    resultOut.hasLockedPad = true;
    resultOut.launchReady = true;
    resultOut.dockedDurationS = sanitizeZero(state.dockedDurationS);
    resultOut.approachFactor01 = 1;
    resultOut.inFunnel = true;
    copyStarshipLandingPadInto(state.lockedPad, resultOut.lockedPad);
    return resultOut;
  }

  // 3. Underground & wrecked-ring safety gate.
  const craftGroundH = safeGroundHeight(ring, pos, groundSampler);
  const isUnderground =
    Number.isFinite(craftGroundH) && pos.h < craftGroundH - STARSHIP_PAD_UNDERGROUND_MARGIN_M;
  if (ring.condition === 'wrecked' || isUnderground) {
    if (state.phase === 'funnel-aligned' || state.phase === 'final-flare') {
      triggerWaveOff(
        state,
        isUnderground ? 'underground' : 'pad-obstructed',
        true,
        pitchRad,
        bankRad,
        reducedMotion,
        resultOut,
      );
    } else {
      state.phase = 'out-of-range';
      state.hasLockedPad = false;
      state.lockedPad.valid = false;
      if (isUnderground) resultOut.waveOffReason = 'underground';
    }
    resultOut.phase = state.phase;
    resultOut.hasLockedPad = false;
    resultOut.lockedPad.valid = false;
    return resultOut;
  }

  // 4. Re-validate locked pad or discover nearest clear pad within approach range (<= 650 m).
  if (state.hasLockedPad) {
    // O(1) center-height check on steady terrain; full cell re-validation if terrain height shifts.
    let stillValid = !padObstructed;
    if (stillValid) {
      const liveGroundH = safeGroundHeight(ring, state.lockedPad.pos, groundSampler);
      if (!Number.isFinite(liveGroundH) || liveGroundH <= STARSHIP_PAD_MIN_GROUND_H_M) {
        stillValid = false;
      } else if (Math.abs(liveGroundH - state.lockedPad.groundH) > 0.25) {
        const cellsAround = Math.max(1, Math.round(C / STARSHIP_PAD_CELL_M));
        const actualCellS = C / cellsAround;
        const seedU32 = starshipPadSeedToU32(ring.seed);
        stillValid = evaluateStarshipPadCellInto(
          ring,
          state.lockedPad.cellS,
          state.lockedPad.cellU,
          seedU32,
          cellsAround,
          actualCellS,
          scratchRevalidatePad,
          groundSampler,
        );
        if (stillValid) {
          copyStarshipLandingPadInto(scratchRevalidatePad, state.lockedPad);
        }
      }
    }

    if (!stillValid) {
      const wasActiveApproach =
        state.phase === 'funnel-aligned' ||
        state.phase === 'final-flare' ||
        state.phase === 'acquiring';
      if (wasActiveApproach) {
        triggerWaveOff(state, 'pad-obstructed', true, pitchRad, bankRad, reducedMotion, resultOut);
        resultOut.phase = state.phase;
        resultOut.hasLockedPad = false;
        resultOut.lockedPad.valid = false;
        return resultOut;
      }
      state.hasLockedPad = false;
      state.lockedPad.valid = false;
    } else {
      const checkDs = deltaPosS(pos, state.lockedPad.pos, C);
      const checkDu = state.lockedPad.pos.u - pos.u;
      const checkDh = state.lockedPad.pos.h - pos.h;
      const checkDist = Math.hypot(checkDs, checkDu, checkDh);
      if (checkDist > unlockRangeM) {
        state.hasLockedPad = false;
        state.lockedPad.valid = false;
        state.phase = 'out-of-range';
        state.phaseElapsedS = 0;
      } else if (state.phase === 'acquiring' && checkDist > 120) {
        // While cruising in `acquiring` (never mid-funnel/flare), switch if a much closer pad appears.
        const excludeS = state.hasLastLaunchedCell ? state.lastLaunchedCellS : Number.NaN;
        const excludeU = state.hasLastLaunchedCell ? state.lastLaunchedCellU : Number.NaN;
        if (
          discoverNearestStarshipPadInto(
            ring,
            pos,
            yawRad,
            maxRangeM,
            scratchRevalidatePad,
            groundSampler,
            excludeS,
            excludeU,
          ) &&
          (scratchRevalidatePad.cellS !== state.lockedPad.cellS ||
            scratchRevalidatePad.cellU !== state.lockedPad.cellU) &&
          scratchRevalidatePad.dist3dM < checkDist * 0.72
        ) {
          copyStarshipLandingPadInto(scratchRevalidatePad, state.lockedPad);
          state.phaseElapsedS = 0;
        }
      }
    }
  }

  if (!state.hasLockedPad && !padObstructed) {
    const excludeS = state.hasLastLaunchedCell ? state.lastLaunchedCellS : Number.NaN;
    const excludeU = state.hasLastLaunchedCell ? state.lastLaunchedCellU : Number.NaN;
    const found = discoverNearestStarshipPadInto(
      ring,
      pos,
      yawRad,
      maxRangeM,
      state.lockedPad,
      groundSampler,
      excludeS,
      excludeU,
    );
    if (found) {
      state.hasLockedPad = true;
      state.phase = 'acquiring';
      state.phaseElapsedS = 0;
    } else {
      state.phase = 'out-of-range';
    }
  }

  if (!state.hasLockedPad) {
    resultOut.phase = 'out-of-range';
    resultOut.hasLockedPad = false;
    resultOut.lockedPad.valid = false;
    return resultOut;
  }

  // 5. Compute wrap-safe approach geometry & glideslope errors relative to locked pad.
  const pad = state.lockedPad;
  const ds = deltaPosS(pos, pad.pos, C);
  const du = pad.pos.u - pos.u;
  const aglDeckM = pos.h - pad.deckH;
  const horizDistM = Math.hypot(ds, du);
  const dist3dM = Math.hypot(horizDistM, aglDeckM);
  pad.horizDistM = sanitizeZero(horizDistM);
  pad.dist3dM = sanitizeZero(dist3dM);

  const bearingToPad = Math.atan2(du, ds);
  const relBearing = shortestAngleDelta(yawRad, bearingToPad);

  // Signed lateral cross-track error perpendicular to pad's approach runway centerline.
  const padFwdS = Math.cos(pad.yawRad);
  const padFwdU = Math.sin(pad.yawRad);
  const lateralErrorM = sanitizeZero(-ds * padFwdU + du * padFwdS);

  const maxGlideslopeAglM =
    ring.ends === 'caps'
      ? Math.max(60, ring.radiusM * 0.35 - pad.deckH)
      : Math.max(220, pad.funnelHeightM * 4.5);
  const targetGlideslopeAglM = clamp(
    horizDistM * STARSHIP_GLIDESLOPE_TAN + 2.5,
    0,
    maxGlideslopeAglM,
  );
  const verticalErrorM = sanitizeZero(aglDeckM - targetGlideslopeAglM);
  const approachFactor01 = sanitizeZero(1 - smoothstep(45, 320, dist3dM));

  const funnelConeRadiusM = pad.radiusM * 0.85 + Math.max(0, aglDeckM) * 0.75;
  const inFunnel =
    horizDistM <= Math.min(260, funnelConeRadiusM + 110) &&
    aglDeckM >= -1.0 &&
    aglDeckM <= maxGlideslopeAglM &&
    Math.abs(verticalErrorM) <= Math.max(28, horizDistM * 0.38);

  resultOut.deltaSM = sanitizeZero(ds);
  resultOut.deltaUM = sanitizeZero(du);
  resultOut.aglDeckM = sanitizeZero(aglDeckM);
  resultOut.horizDistM = sanitizeZero(horizDistM);
  resultOut.dist3dM = sanitizeZero(dist3dM);
  resultOut.bearingToPadRad = sanitizeZero(bearingToPad);
  resultOut.relativeBearingRad = relBearing;
  resultOut.lateralErrorM = lateralErrorM;
  resultOut.targetGlideslopeAglM = sanitizeZero(targetGlideslopeAglM);
  resultOut.verticalErrorM = verticalErrorM;
  resultOut.inFunnel = inFunnel;
  resultOut.approachFactor01 = approachFactor01;

  // 6. Pilot manual abort wave-off check.
  if (requestAbort && (state.phase === 'funnel-aligned' || state.phase === 'final-flare')) {
    triggerWaveOff(state, 'aborted', false, pitchRad, bankRad, reducedMotion, resultOut);
    resultOut.phase = state.phase;
    resultOut.hasLockedPad = true;
    copyStarshipLandingPadInto(pad, resultOut.lockedPad);
    return resultOut;
  }

  // 7. Speed & bank envelope safety checks -> automatic wave-off!
  const flareMaxSpeed = reducedMotion
    ? STARSHIP_FLARE_REDUCED_MAX_SPEED_MPS
    : STARSHIP_FLARE_MAX_SPEED_MPS;
  const maxSafeSpeed =
    state.phase === 'final-flare' ? flareMaxSpeed : STARSHIP_FUNNEL_MAX_SPEED_MPS;
  const maxSafeBank =
    state.phase === 'final-flare' ? STARSHIP_FLARE_MAX_BANK_RAD : STARSHIP_FUNNEL_MAX_BANK_RAD;

  if (state.phase === 'funnel-aligned' || state.phase === 'final-flare') {
    if (speedMps > maxSafeSpeed) {
      triggerWaveOff(state, 'overspeed', false, pitchRad, bankRad, reducedMotion, resultOut);
      resultOut.phase = state.phase;
      resultOut.hasLockedPad = true;
      copyStarshipLandingPadInto(pad, resultOut.lockedPad);
      return resultOut;
    }
    if (Math.abs(bankRad) > maxSafeBank) {
      triggerWaveOff(state, 'overbank', false, pitchRad, bankRad, reducedMotion, resultOut);
      resultOut.phase = state.phase;
      resultOut.hasLockedPad = true;
      copyStarshipLandingPadInto(pad, resultOut.lockedPad);
      return resultOut;
    }
  }

  // 8. State transitions: acquiring -> funnel-aligned -> final-flare -> docked.
  const canEnterFunnel =
    engageLanding &&
    inFunnel &&
    speedMps <= STARSHIP_FUNNEL_MAX_SPEED_MPS &&
    Math.abs(bankRad) <= STARSHIP_FUNNEL_MAX_BANK_RAD;

  const canEnterFlare =
    engageLanding &&
    horizDistM <= pad.radiusM * 2.2 &&
    aglDeckM >= -0.5 &&
    aglDeckM <= Math.max(38, pad.funnelHeightM * 0.95) &&
    speedMps <= flareMaxSpeed &&
    Math.abs(bankRad) <= STARSHIP_FLARE_MAX_BANK_RAD;

  if (state.phase === 'acquiring') {
    if (canEnterFlare) {
      state.phase = 'final-flare';
      state.phaseElapsedS = 0;
    } else if (canEnterFunnel) {
      state.phase = 'funnel-aligned';
      state.phaseElapsedS = 0;
    }
  } else if (state.phase === 'funnel-aligned') {
    if (canEnterFlare) {
      state.phase = 'final-flare';
      state.phaseElapsedS = 0;
    } else if (!inFunnel && horizDistM > pad.radiusM * 3.0) {
      state.phase = 'acquiring';
      state.phaseElapsedS = 0;
    }
  }

  // 9. Compute guidance, wind-drift compensation, and auto-level flare commands.
  const rateMax = reducedMotion ? 0.85 : 1.9;
  const windCompS = sanitizeZero(clamp(-windSMps, -MAX_WIND_COMP_MPS, MAX_WIND_COMP_MPS));
  const windCompU = sanitizeZero(clamp(-windUMps, -MAX_WIND_COMP_MPS, MAX_WIND_COMP_MPS));

  if (state.phase === 'acquiring') {
    // Gentle bearing & glideslope guidance toward funnel entry.
    const gainHoriz = 0.25;
    const desiredHorizSpeed = clamp(horizDistM * gainHoriz, 10, reducedMotion ? 36 : 55);
    const dirS = horizDistM > 1e-4 ? ds / horizDistM : 0;
    const dirU = horizDistM > 1e-4 ? du / horizDistM : 0;
    resultOut.windCompSMps = sanitizeZero(windCompS * 0.5);
    resultOut.windCompUMps = sanitizeZero(windCompU * 0.5);
    resultOut.cmdVelSMps = sanitizeZero(dirS * desiredHorizSpeed + resultOut.windCompSMps);
    resultOut.cmdVelUMps = sanitizeZero(dirU * desiredHorizSpeed + resultOut.windCompUMps);
    resultOut.cmdVerticalSpeedMps = sanitizeZero(clamp(-verticalErrorM * 0.35, -14, 12));
    resultOut.cmdYawRateRadps = sanitizeZero(clamp(relBearing * 1.4, -rateMax, rateMax));
    resultOut.cmdPitchRateRadps = sanitizeZero(clamp(-pitchRad * 1.5, -rateMax, rateMax));
    resultOut.cmdRollRateRadps = sanitizeZero(clamp(-bankRad * 1.8, -rateMax, rateMax));
    resultOut.cmdThrottle01 = sanitizeZero(clamp(desiredHorizSpeed / 65, 0.2, 0.8));
  } else if (state.phase === 'funnel-aligned') {
    // Glideslope tracking with full crosswind drift compensation.
    const maxTrackSpeed = reducedMotion ? 24 : 36;
    const desiredHorizSpeed = clamp(horizDistM * 0.45, 0, maxTrackSpeed);
    const dirS = horizDistM > 1e-4 ? ds / horizDistM : 0;
    const dirU = horizDistM > 1e-4 ? du / horizDistM : 0;
    resultOut.windCompSMps = windCompS;
    resultOut.windCompUMps = windCompU;
    resultOut.cmdVelSMps = sanitizeZero(dirS * desiredHorizSpeed + windCompS);
    resultOut.cmdVelUMps = sanitizeZero(dirU * desiredHorizSpeed + windCompU);
    resultOut.cmdVerticalSpeedMps = sanitizeZero(
      clamp(-verticalErrorM * 0.55 - 2.2, reducedMotion ? -8.5 : -14.0, 6.0),
    );
    resultOut.cmdYawRateRadps = sanitizeZero(clamp(relBearing * 1.8, -rateMax, rateMax));
    resultOut.cmdPitchRateRadps = sanitizeZero(clamp(-pitchRad * 2.2, -rateMax, rateMax));
    resultOut.cmdRollRateRadps = sanitizeZero(clamp(-bankRad * 2.6, -rateMax, rateMax));
    resultOut.cmdThrottle01 = sanitizeZero(clamp(0.25 + (horizDistM / 220) * 0.35, 0.2, 0.6));
  } else if (state.phase === 'final-flare') {
    // Check clean touchdown condition!
    const safeSink = Math.abs(verticalSpeedMps) <= STARSHIP_TOUCHDOWN_MAX_SINK_MPS;
    const safeLevel = Math.abs(bankRad) <= 0.28;
    const insidePad = horizDistM <= pad.radiusM * 0.85;
    if (aglDeckM <= STARSHIP_TOUCHDOWN_AGL_M && insidePad && safeSink && safeLevel) {
      state.phase = 'docked';
      state.phaseElapsedS = 0;
      state.dockedDurationS = 0;
      state.totalTouchdowns += 1;
      resultOut.phase = 'docked';
      resultOut.hasLockedPad = true;
      resultOut.touchdownJustNow = true;
      resultOut.launchReady = true;
      resultOut.approachFactor01 = 1;
      resultOut.inFunnel = true;
      copyStarshipLandingPadInto(pad, resultOut.lockedPad);
      return resultOut;
    }

    // Smooth ground-effect cushioned descent + wind-drift counter-steering + auto-level & pad yaw align.
    const maxFlareSink = reducedMotion ? 7.5 : 13.0;
    const targetSinkMps = -clamp(1.2 + Math.max(0, aglDeckM) * 0.28, 1.2, maxFlareSink);
    const maxLateralCapture = reducedMotion ? 11 : 18;
    const captureVelS = clamp(ds * 0.85, -maxLateralCapture, maxLateralCapture);
    const captureVelU = clamp(du * 0.85, -maxLateralCapture, maxLateralCapture);
    const padYawErr = shortestAngleDelta(yawRad, pad.yawRad);

    resultOut.windCompSMps = windCompS;
    resultOut.windCompUMps = windCompU;
    resultOut.cmdVelSMps = sanitizeZero(captureVelS + windCompS);
    resultOut.cmdVelUMps = sanitizeZero(captureVelU + windCompU);
    resultOut.cmdVerticalSpeedMps = sanitizeZero(targetSinkMps);
    resultOut.cmdYawRateRadps = sanitizeZero(clamp(padYawErr * 2.0, -rateMax, rateMax));
    resultOut.cmdPitchRateRadps = sanitizeZero(clamp(-pitchRad * 3.2, -rateMax, rateMax));
    resultOut.cmdRollRateRadps = sanitizeZero(clamp(-bankRad * 3.6, -rateMax, rateMax));
    resultOut.cmdThrottle01 = sanitizeZero(clamp(0.15 + Math.max(0, aglDeckM) * 0.008, 0.12, 0.42));
  }

  resultOut.phase = state.phase;
  resultOut.hasLockedPad = true;
  copyStarshipLandingPadInto(pad, resultOut.lockedPad);
  return resultOut;
}
