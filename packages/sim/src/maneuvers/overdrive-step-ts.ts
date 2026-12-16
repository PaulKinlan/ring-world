// Pure-TypeScript reference stepper for craft maneuvers (0-ULP bit-identical to WASM).

import {
  BARREL_ROLL_MIN_COMBO_SPEED_MPS,
  clamp,
  cleanZero,
  detCos2Pi,
  detExpNeg,
  detSin2Pi,
  detSinQ1,
  HALF_PI,
  SHOCK_PULSE_DECAY_PER_S,
  safeFinite,
  smoothstep,
  TWO_PI,
  VACUUM_AIR_THRESHOLD,
  VACUUM_BOOST_DRAIN_SCALE,
} from './overdrive-math.ts';
import {
  computeCoolingRatePerS,
  computeLocalSpeedOfSoundMps,
  fillSonicConeTelemetry,
  getCraftManeuverProfile,
} from './overdrive-telemetry.ts';
import {
  awardComboEvent,
  resetNeutralAerobaticOutputs,
  triggerBarrelRoll,
  triggerBoostPulse,
  triggerSplitSTurn,
} from './overdrive-triggers.ts';
import {
  CANYON_SKIM_MAX_AGL_M,
  CANYON_SKIM_MIN_SPEED_MPS,
  type CraftManeuverInput,
  type CraftManeuverState,
  type CraftManeuverStepOutput,
  MAX_MANEUVER_DT_S,
  type ManeuverComboEventKind,
  type OverdriveTier,
  REDUCED_MOTION_MANEUVER_ROLL_RAD,
  SONIC_CONE_MIN_AIR_DENSITY,
} from './types.ts';

/**
 * Pure-TS fallback for `stepCraftManeuversInto` (0-ULP bit-identical to `maneuvers-kernel.wat`).
 */
export function stepCraftManeuversIntoTs(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
  out: CraftManeuverStepOutput,
): CraftManeuverStepOutput {
  const profile = getCraftManeuverProfile(state.tier);
  state.tier = profile.tier;
  const od = state.overdrive;
  const ab = state.aerobatic;
  const cb = state.combo;

  const dt = clamp(safeFinite(dtS, 0), 0, MAX_MANEUVER_DT_S);
  const speedMps = Math.max(0, safeFinite(input.speedMps, 0));
  const altitudeM = Math.max(0, safeFinite(input.altitudeM, 0));
  const altAglM = Math.max(0, safeFinite(input.altAglM, 0));
  const airDensity = clamp(input.airDensity, 0, 2);
  const thermalUpdraftMps = safeFinite(input.thermalUpdraftMps, 0);
  const boostHeld = Boolean(input.boostHeld);
  const reducedMotion = Boolean(input.reducedMotion);

  // Sanitize any externally mutated non-finite state fields before integrating.
  od.heat = clamp(od.heat, 0, 1);
  od.energy = clamp(od.energy, 0, 1);
  od.pulseRemainingS = Math.max(0, safeFinite(od.pulseRemainingS, 0));
  od.pulseTotalDurationS = Math.max(0, safeFinite(od.pulseTotalDurationS, 0));
  od.pulsePeakImpulseMps = Math.max(0, safeFinite(od.pulsePeakImpulseMps, 0));
  od.pulseCooldownS = Math.max(0, safeFinite(od.pulseCooldownS, 0));
  od.rechargeDelayS = Math.max(0, safeFinite(od.rechargeDelayS, 0));
  ab.barrelCooldownS = Math.max(0, safeFinite(ab.barrelCooldownS, 0));
  ab.splitSCooldownS = Math.max(0, safeFinite(ab.splitSCooldownS, 0));
  ab.slingshotCooldownS = Math.max(0, safeFinite(ab.slingshotCooldownS, 0));
  ab.slingshotActiveS = Math.max(0, safeFinite(ab.slingshotActiveS, 0));
  state.sonic.shockPulse = clamp(state.sonic.shockPulse, 0, 1);

  let slingshotTriggered = false;
  let sonicBoomTriggered = false;
  let comboEvent: ManeuverComboEventKind | null = null;
  let splitSExitKickMps = 0;
  let completedSplitSYawFlip = false;

  if (dt > 0) {
    state.totalTimeS = cleanZero(state.totalTimeS + dt);

    // 1. Decay timers, cooldowns, shockwave pulse, and combo expiry window.
    od.pulseCooldownS = cleanZero(Math.max(0, od.pulseCooldownS - dt));
    od.rechargeDelayS = cleanZero(Math.max(0, od.rechargeDelayS - dt));
    ab.barrelCooldownS = cleanZero(Math.max(0, ab.barrelCooldownS - dt));
    ab.splitSCooldownS = cleanZero(Math.max(0, ab.splitSCooldownS - dt));
    ab.slingshotCooldownS = cleanZero(Math.max(0, ab.slingshotCooldownS - dt));

    if (state.sonic.shockPulse > 0) {
      const decayed = state.sonic.shockPulse * detExpNeg(-SHOCK_PULSE_DECAY_PER_S * dt);
      state.sonic.shockPulse = decayed < 1e-4 ? 0 : cleanZero(decayed);
    }

    if (cb.comboTimerS > 0) {
      cb.comboTimerS = cleanZero(Math.max(0, cb.comboTimerS - dt));
      if (cb.comboTimerS === 0) {
        cb.chainCount = 0;
        cb.multiplier = 1;
        cb.chainScore = 0;
      }
    }

    // 2. Process optional rising-edge maneuver triggers embedded in input.
    if (input.boostPulsePressed) {
      triggerBoostPulse(state);
    }
    if (input.barrelRollDir === -1 || input.barrelRollDir === 1) {
      triggerBarrelRoll(state, input.barrelRollDir);
    }
    if (input.splitSPressed) {
      triggerSplitSTurn(state, { altAglM });
    }

    // 3. Sustained boost capacitor drain & altitude-aware thermal load / overheat vent.
    if (od.energy >= profile.boostMinEnergy) {
      od.boostDepleted = false;
    }
    let boostEffective = boostHeld && !od.overheated && !od.boostDepleted && od.energy > 0;

    if (boostEffective) {
      const drainScale = airDensity < VACUUM_AIR_THRESHOLD ? VACUUM_BOOST_DRAIN_SCALE : 1;
      od.energy = clamp(od.energy - profile.boostEnergyDrainPerS * drainScale * dt, 0, 1);
      od.rechargeDelayS = profile.energyRechargeDelayS;
      if (od.energy <= 0) {
        od.energy = 0;
        od.boostDepleted = true;
      }

      const altCoolMitigation =
        clamp(altitudeM / 11_000, 0, 1) * clamp(airDensity / 0.25, 0, 1) * 0.22;
      od.heat = clamp(od.heat + profile.boostHeatRatePerS * (1 - altCoolMitigation) * dt, 0, 1);
      if (od.heat >= 1) {
        od.heat = 1;
        od.overheated = true;
        od.pulseRemainingS = 0;
        od.pulsePeakImpulseMps = 0;
        boostEffective = false;
      }
    } else {
      const coolRate = computeCoolingRatePerS(profile, altitudeM, airDensity, od.overheated);
      od.heat = clamp(od.heat - coolRate * dt, 0, 1);
      if (od.overheated && od.heat <= profile.overheatRecoveryThreshold) {
        od.overheated = false;
      }
      if (od.rechargeDelayS <= 0 && od.pulseRemainingS <= 0) {
        od.energy = clamp(od.energy + profile.energyRechargeRatePerS * dt, 0, 1);
        if (od.energy >= profile.boostMinEnergy) {
          od.boostDepleted = false;
        }
      }
    }

    od.boostEffective = boostEffective;
    od.ventProgress = od.overheated
      ? clamp((1 - od.heat) / Math.max(1e-6, 1 - profile.overheatRecoveryThreshold), 0, 1)
      : 0;

    // 4. Advance boost-pulse surge window.
    if (od.pulseRemainingS > 0) {
      od.pulseRemainingS = cleanZero(Math.max(0, od.pulseRemainingS - dt));
      if (od.pulseRemainingS === 0) {
        od.pulsePeakImpulseMps = 0;
        od.pulseTotalDurationS = 0;
      }
    }

    // 5. Thermal Slingshot: entering a rising thermal column during boost/pulse converts
    //    updraft energy into free capacitor recharge, heat vent, and a speed burst.
    if (
      (boostEffective || od.pulseRemainingS > 0) &&
      airDensity > VACUUM_AIR_THRESHOLD &&
      thermalUpdraftMps >= profile.slingshotMinUpdraftMps &&
      ab.slingshotCooldownS <= 0
    ) {
      const updraftScale = clamp(
        thermalUpdraftMps / (profile.slingshotMinUpdraftMps * 2),
        0.75,
        1.5,
      );
      od.energy = clamp(od.energy + profile.slingshotEnergyGain * updraftScale, 0, 1);
      od.boostDepleted = false;
      od.heat = clamp(od.heat - profile.slingshotHeatVent, 0, 1);
      if (od.overheated && od.heat <= profile.overheatRecoveryThreshold) {
        od.overheated = false;
      }
      ab.slingshotActiveS = profile.slingshotDurationS;
      ab.slingshotTotalDurationS = profile.slingshotDurationS;
      ab.slingshotPeakBurstMps = cleanZero(profile.slingshotSpeedBurstMps * updraftScale);
      ab.slingshotCooldownS = profile.slingshotCooldownS;
      state.sonic.shockPulse = Math.max(state.sonic.shockPulse, 0.85);
      if (ab.activeKind === 'none') {
        ab.activeKind = 'thermal-slingshot';
        ab.elapsedS = 0;
        ab.durationS = profile.slingshotDurationS;
      }
      slingshotTriggered = true;
      awardComboEvent(state, profile, 'thermal-slingshot', 1);
      comboEvent = 'thermal-slingshot';
    }

    // 6. Advance active Thermal Slingshot burst timer.
    if (ab.slingshotActiveS > 0) {
      ab.slingshotActiveS = cleanZero(Math.max(0, ab.slingshotActiveS - dt));
      if (ab.slingshotActiveS === 0) {
        ab.slingshotPeakBurstMps = 0;
        ab.slingshotTotalDurationS = 0;
        if (ab.activeKind === 'thermal-slingshot') {
          ab.activeKind = 'none';
          ab.elapsedS = 0;
          ab.durationS = 0;
        }
      }
    }

    // 7. Advance active aerobatic maneuver (barrel-roll evade or high-G split-S).
    if (ab.activeKind === 'barrel-roll') {
      ab.elapsedS = cleanZero(ab.elapsedS + dt);
      const dur = Math.max(1e-6, ab.durationS);
      if (ab.elapsedS >= dur) {
        ab.activeKind = ab.slingshotActiveS > 0 ? 'thermal-slingshot' : 'none';
        ab.direction = 0;
        ab.elapsedS = 0;
        ab.durationS = ab.slingshotActiveS > 0 ? ab.slingshotTotalDurationS : 0;
        resetNeutralAerobaticOutputs(ab);
        if (speedMps >= BARREL_ROLL_MIN_COMBO_SPEED_MPS) {
          awardComboEvent(state, profile, 'barrel-evade', 1);
          comboEvent = 'barrel-evade';
        }
      } else {
        const u = clamp(ab.elapsedS / dur, 0, 1);
        const dir = ab.direction < 0 ? -1 : 1;
        ab.rollAngleRad = cleanZero(dir * TWO_PI * (u - detSin2Pi(u) / TWO_PI));
        ab.rollRateRadS = cleanZero(dir * (TWO_PI / dur) * (1 - detCos2Pi(u)));
        ab.evadeActive =
          u >= profile.barrelRollEvadeStartFrac && u <= profile.barrelRollEvadeEndFrac;
        const sinEnv = detSin2Pi(u * 0.5);
        ab.crosswindShed = cleanZero(profile.barrelRollCrosswindShed * sinEnv);
        ab.lateralDodgeMps = cleanZero(dir * profile.barrelRollLateralDodgeMps * sinEnv);
        ab.gLoad = cleanZero(1 + 1.4 * sinEnv);
        ab.pitchPullRateRadS = 0;
        ab.yawFlipProgress = 0;
      }
    } else if (ab.activeKind === 'split-s') {
      ab.elapsedS = cleanZero(ab.elapsedS + dt);
      const dur = Math.max(1e-6, ab.durationS);
      if (ab.elapsedS >= dur) {
        ab.activeKind = ab.slingshotActiveS > 0 ? 'thermal-slingshot' : 'none';
        ab.direction = 0;
        ab.elapsedS = 0;
        ab.durationS = ab.slingshotActiveS > 0 ? ab.slingshotTotalDurationS : 0;
        resetNeutralAerobaticOutputs(ab);
        splitSExitKickMps = profile.splitSExitBurstMps;
        completedSplitSYawFlip = true;
        awardComboEvent(state, profile, 'split-s-turn', 1);
        comboEvent = 'split-s-turn';
      } else {
        const u = clamp(ab.elapsedS / dur, 0, 1);
        const rollInEnd = 0.22;
        const rollFrac = smoothstep(0, rollInEnd, u);
        ab.rollAngleRad = cleanZero(Math.PI * rollFrac);
        if (u < rollInEnd) {
          const rU = u / rollInEnd;
          ab.rollRateRadS = cleanZero((Math.PI / (rollInEnd * dur)) * 6 * rU * (1 - rU));
        } else {
          ab.rollRateRadS = 0;
        }
        const pullStart = 0.15;
        const pullEnd = 0.95;
        const pullSpan = (pullEnd - pullStart) * dur;
        const pU = clamp((u - pullStart) / (pullEnd - pullStart), 0, 1);
        ab.yawFlipProgress = smoothstep(0, 1, pU);
        ab.pitchPullRateRadS =
          u >= pullStart && u <= pullEnd ? cleanZero((Math.PI / pullSpan) * 6 * pU * (1 - pU)) : 0;
        ab.gLoad = cleanZero(1 + (profile.splitSMaxGLoad - 1) * detSin2Pi(u * 0.5));
        ab.evadeActive = false;
        ab.crosswindShed = 0;
        ab.lateralDodgeMps = 0;
      }
    } else {
      resetNeutralAerobaticOutputs(ab);
    }

    // 8. Low-altitude high-speed canyon-skim combo progression (`agl < 35 m`, `speed > 90 m/s`).
    const skimming =
      altAglM > 0 && altAglM < CANYON_SKIM_MAX_AGL_M && speedMps > CANYON_SKIM_MIN_SPEED_MPS;
    cb.canyonSkimming = skimming;
    if (skimming) {
      cb.canyonSkimTimeS = cleanZero(cb.canyonSkimTimeS + dt);
      cb.canyonSkimAccumulatorS = cleanZero(cb.canyonSkimAccumulatorS + dt);
      while (cb.canyonSkimAccumulatorS >= profile.skimTickIntervalS) {
        cb.canyonSkimAccumulatorS = cleanZero(
          cb.canyonSkimAccumulatorS - profile.skimTickIntervalS,
        );
        awardComboEvent(state, profile, 'canyon-skim', 1);
        comboEvent = 'canyon-skim';
      }
    } else {
      cb.canyonSkimTimeS = 0;
      cb.canyonSkimAccumulatorS = 0;
    }
  }

  // 9. Combine overdrive surge speed, Mach crossing, overdrive tier, and sonic-cone telemetry.
  const pulseFrac =
    od.pulseTotalDurationS > 0 ? clamp(od.pulseRemainingS / od.pulseTotalDurationS, 0, 1) : 0;
  const pulseBonusMps = od.pulsePeakImpulseMps * detSinQ1(pulseFrac * HALF_PI);
  const slingFrac =
    ab.slingshotTotalDurationS > 0
      ? clamp(ab.slingshotActiveS / ab.slingshotTotalDurationS, 0, 1)
      : 0;
  const slingBonusMps = ab.slingshotPeakBurstMps * detSinQ1(slingFrac * HALF_PI);
  const bonusForwardSpeedMps = cleanZero(pulseBonusMps + slingBonusMps + splitSExitKickMps);

  const highEnergyDrive = od.boostEffective || od.pulseRemainingS > 0 || ab.slingshotActiveS > 0;
  const baseMult = highEnergyDrive ? profile.overdriveSpeedMultiplier : 1;
  const comboMomentum = highEnergyDrive || cb.canyonSkimming ? (cb.multiplier - 1) * 0.02 : 0;
  const speedMultiplier = cleanZero(baseMult + comboMomentum);

  const localC = computeLocalSpeedOfSoundMps(altitudeM);
  const machRatio = cleanZero(speedMps / localC);
  if (dt > 0 && airDensity > SONIC_CONE_MIN_AIR_DENSITY && od.prevMachRatio < 1 && machRatio >= 1) {
    sonicBoomTriggered = true;
    state.sonic.shockPulse = Math.max(state.sonic.shockPulse, 0.95);
  }
  if (dt > 0) {
    od.prevMachRatio = machRatio;
  }

  let overdriveTier: OverdriveTier = 0;
  if (
    od.pulseRemainingS > 0 ||
    ab.slingshotActiveS > 0 ||
    (od.boostEffective && machRatio >= 1.8)
  ) {
    overdriveTier = 3;
  } else if (
    (od.boostEffective &&
      (machRatio >= 0.95 || speedMps >= profile.baseBoostSpeedMps * 1.05 || cb.multiplier >= 4)) ||
    machRatio >= 1
  ) {
    overdriveTier = 2;
  } else if (od.boostEffective || speedMps >= profile.baseBoostSpeedMps * 0.7) {
    overdriveTier = 1;
  }
  od.overdriveTier = overdriveTier;
  od.ventProgress = od.overheated
    ? clamp((1 - od.heat) / Math.max(1e-6, 1 - profile.overheatRecoveryThreshold), 0, 1)
    : 0;

  fillSonicConeTelemetry(
    speedMps,
    localC,
    airDensity,
    state.sonic.shockPulse,
    overdriveTier,
    state.sonic,
  );

  // 10. Write step output with comfort clamping for `reducedMotion`.
  out.overdriveTier = overdriveTier;
  out.overheated = od.overheated;
  out.boostEffective = od.boostEffective;
  out.speedMultiplier = speedMultiplier;
  out.bonusForwardSpeedMps = bonusForwardSpeedMps;
  out.lateralDodgeMps = cleanZero(ab.lateralDodgeMps);
  if (reducedMotion) {
    out.rollAngleRad = clamp(
      ab.rollAngleRad * 0.02,
      -REDUCED_MOTION_MANEUVER_ROLL_RAD,
      REDUCED_MOTION_MANEUVER_ROLL_RAD,
    );
    out.rollRateRadS = clamp(ab.rollRateRadS * 0.02, -0.35, 0.35);
  } else {
    out.rollAngleRad = cleanZero(ab.rollAngleRad);
    out.rollRateRadS = cleanZero(ab.rollRateRadS);
  }
  out.pitchPullRateRadS = cleanZero(ab.pitchPullRateRadS);
  out.yawFlipProgress = completedSplitSYawFlip ? 1 : cleanZero(ab.yawFlipProgress);
  out.gLoad = cleanZero(ab.gLoad);
  out.evadeActive = ab.evadeActive;
  out.crosswindShed = cleanZero(ab.crosswindShed);
  out.slingshotTriggered = slingshotTriggered;
  out.sonicBoomTriggered = sonicBoomTriggered;
  out.comboEvent = comboEvent;
  out.comboMultiplier = cb.multiplier;
  out.comboScore = cb.score;
  out.machRatio = state.sonic.machRatio;
  out.coneHalfAngleRad = state.sonic.coneHalfAngleRad;
  out.shockPulse = state.sonic.shockPulse;
  out.condensationAlpha = state.sonic.condensationAlpha;
  return out;
}
