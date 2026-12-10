import { fromAbsS, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  type BoostGateTarget,
  CANYON_SKIM_MAX_AGL_M,
  CANYON_SKIM_MIN_SPEED_MPS,
  checkBoostGatePass,
  computeCoolingRatePerS,
  computeLocalSpeedOfSoundMps,
  computeSonicConeTelemetry,
  createCraftManeuverState,
  createManeuverStepOutput,
  getCraftManeuverProfile,
  isManeuverPosOnOptionBWindow,
  MANEUVER_COMBO_MAX_MULTIPLIER,
  MANEUVER_OPTION_B_WINDOW_MARGIN,
  REDUCED_MOTION_MANEUVER_ROLL_RAD,
  recordBoostGatePass,
  resetCraftManeuverState,
  resolveManeuverOptionBBandPairs,
  SEA_LEVEL_SPEED_OF_SOUND_MPS,
  SONIC_CONE_MAX_SIN_ALPHA,
  SONIC_CONE_MIN_SIN_ALPHA,
  stepCraftManeuvers,
  stepCraftManeuversBatch,
  stepCraftManeuversInto,
  TROPOPAUSE_SPEED_OF_SOUND_MPS,
  triggerBarrelRoll,
  triggerBoostPulse,
  triggerSplitSTurn,
  wrapManeuverAbsS,
} from './public.ts';

function assertNoNegZeroOrNonFinite(obj: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'number') {
      expect(Number.isFinite(value), `${key} must be finite`).toBe(true);
      expect(Object.is(value, -0), `${key} must not be -0`).toBe(false);
    }
  }
}

describe('craft boost overdrive, sonic-cone telemetry, aerobatics & combo chains', () => {
  it('builds heat under sustained boost, locks out during overheat vent, and cools faster at cool high altitude', () => {
    for (const tier of ['flycycle', 'ship'] as const) {
      const profile = getCraftManeuverProfile(tier);
      const state = createCraftManeuverState(tier);

      // High-altitude cool air (9 km, rho = 0.35) cools strictly faster than warm sea-level air (0 m, rho = 1.0).
      const seaLevelCool = computeCoolingRatePerS(profile, 0, 1.0, false);
      const highAltCool = computeCoolingRatePerS(profile, 9_000, 0.35, false);
      const vacuumCool = computeCoolingRatePerS(profile, 35_000, 0, false);
      expect(highAltCool).toBeGreaterThan(seaLevelCool);
      expect(vacuumCool).toBeGreaterThan(0);

      // Push heat to 1.0 via sustained sea-level boost (refilling energy midway so thermal limit triggers first).
      let overheatedAtStep = -1;
      for (let i = 0; i < 600; i++) {
        if (state.overdrive.energy < 0.3) state.overdrive.energy = 0.9;
        const out = stepCraftManeuvers(
          state,
          {
            boostHeld: true,
            speedMps: profile.baseBoostSpeedMps,
            altitudeM: 20,
            altAglM: 20,
            airDensity: 1.0,
          },
          1 / 60,
        );
        if (out.overheated) {
          overheatedAtStep = i;
          break;
        }
      }
      expect(overheatedAtStep).toBeGreaterThan(0);
      expect(state.overdrive.overheated).toBe(true);
      expect(state.overdrive.heat).toBe(1);
      // Boost pulse and sustained boost are blocked during overheat vent lockout.
      expect(triggerBoostPulse(state)).toBe(false);

      const lockedOut = stepCraftManeuvers(
        state,
        {
          boostHeld: true,
          speedMps: profile.baseBoostSpeedMps * 0.5,
          altitudeM: 9_000,
          altAglM: 9_000,
          airDensity: 0.35,
        },
        0.5,
      );
      expect(lockedOut.boostEffective).toBe(false);
      expect(state.overdrive.ventProgress).toBeGreaterThan(0);

      // Cool down until overheat clears cleanly at <= overheatRecoveryThreshold.
      for (let i = 0; i < 120; i++) {
        stepCraftManeuvers(
          state,
          {
            boostHeld: false,
            speedMps: profile.baseBoostSpeedMps * 0.5,
            altitudeM: 9_000,
            altAglM: 9_000,
            airDensity: 0.35,
          },
          0.05,
        );
        if (!state.overdrive.overheated) break;
      }
      expect(state.overdrive.overheated).toBe(false);
      expect(state.overdrive.heat).toBeLessThanOrEqual(profile.overheatRecoveryThreshold);
      expect(state.overdrive.ventProgress).toBe(0);

      // Vacuum overheat must still recover via radiative venting (never soft-locks).
      state.overdrive.heat = 1;
      state.overdrive.overheated = true;
      for (let i = 0; i < 120; i++) {
        stepCraftManeuvers(
          state,
          { boostHeld: false, speedMps: 500, altitudeM: 35_000, altAglM: 35_000, airDensity: 0 },
          0.05,
        );
      }
      expect(state.overdrive.overheated).toBe(false);
    }
  });

  it('fires triggerBoostPulse with decaying surge, shockPulse, cooldown, and capacitor gates', () => {
    const state = createCraftManeuverState('ship');
    const profile = getCraftManeuverProfile('ship');

    expect(triggerBoostPulse(state)).toBe(true);
    expect(state.overdrive.energy).toBeCloseTo(1 - profile.pulseEnergyCost, 6);
    expect(state.overdrive.heat).toBeCloseTo(profile.pulseHeatSpike, 6);
    expect(state.sonic.shockPulse).toBe(1);
    expect(state.overdrive.overdriveTier).toBe(3);

    // Immediate second pulse rejected by cooldown.
    expect(triggerBoostPulse(state)).toBe(false);

    const tick1 = stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 450, altitudeM: 500, altAglM: 200, airDensity: 0.94 },
      1 / 60,
    );
    expect(tick1.overdriveTier).toBe(3);
    expect(tick1.bonusForwardSpeedMps).toBeGreaterThan(profile.pulseImpulseMps * 0.95);
    expect(tick1.shockPulse).toBeGreaterThan(0.9);
    expect(tick1.speedMultiplier).toBeGreaterThanOrEqual(profile.overdriveSpeedMultiplier);

    // Advance past pulse duration & cooldown; burst and shockPulse decay cleanly, pulse re-enables.
    for (let i = 0; i < 120; i++) {
      stepCraftManeuvers(
        state,
        { boostHeld: false, speedMps: 300, altitudeM: 500, altAglM: 200, airDensity: 0.94 },
        1 / 60,
      );
    }
    const post = stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 300, altitudeM: 500, altAglM: 200, airDensity: 0.94 },
      1 / 60,
    );
    expect(post.bonusForwardSpeedMps).toBe(0);
    expect(post.shockPulse).toBeLessThan(0.01);
    expect(triggerBoostPulse(state)).toBe(true);

    // Low energy rejects pulse.
    state.overdrive.pulseCooldownS = 0;
    state.overdrive.energy = profile.pulseEnergyCost * 0.5;
    expect(triggerBoostPulse(state)).toBe(false);
  });

  it('computes ISA Mach ratio, clamped sonic-cone half-angle, atmospheric boom, and strict vacuum zeroing', () => {
    expect(computeLocalSpeedOfSoundMps(0)).toBeCloseTo(SEA_LEVEL_SPEED_OF_SOUND_MPS, 3);
    expect(computeLocalSpeedOfSoundMps(15_000)).toBeCloseTo(TROPOPAUSE_SPEED_OF_SOUND_MPS, 2);
    expect(computeLocalSpeedOfSoundMps(5_000)).toBeLessThan(SEA_LEVEL_SPEED_OF_SOUND_MPS);
    expect(computeLocalSpeedOfSoundMps(5_000)).toBeGreaterThan(TROPOPAUSE_SPEED_OF_SOUND_MPS);

    // Subsonic -> zero cone and condensation.
    const subsonic = computeSonicConeTelemetry(200, 0, 1.0, 0, 0);
    expect(subsonic.machRatio).toBeCloseTo(200 / SEA_LEVEL_SPEED_OF_SOUND_MPS, 4);
    expect(subsonic.coneHalfAngleRad).toBe(0);
    expect(subsonic.condensationAlpha).toBe(0);

    // Mach 2.0 in atmosphere -> sin(alpha) = 0.5 -> alpha = pi/6.
    const mach2 = computeSonicConeTelemetry(SEA_LEVEL_SPEED_OF_SOUND_MPS * 2, 0, 1.0, 0.2, 2);
    expect(mach2.machRatio).toBeCloseTo(2.0, 4);
    expect(Math.sin(mach2.coneHalfAngleRad)).toBeCloseTo(0.5, 4);
    expect(mach2.condensationAlpha).toBeGreaterThan(0.5);

    // Hypersonic Mach 8 -> clamped to SONIC_CONE_MIN_SIN_ALPHA (0.22).
    const mach8 = computeSonicConeTelemetry(SEA_LEVEL_SPEED_OF_SOUND_MPS * 8, 0, 1.0, 0, 3);
    expect(Math.sin(mach8.coneHalfAngleRad)).toBeCloseTo(SONIC_CONE_MIN_SIN_ALPHA, 6);

    // Transonic Mach 0.95 -> clamped to SONIC_CONE_MAX_SIN_ALPHA (0.82).
    const transonic = computeSonicConeTelemetry(SEA_LEVEL_SPEED_OF_SOUND_MPS * 0.95, 0, 1.0, 0, 1);
    expect(Math.sin(transonic.coneHalfAngleRad)).toBeCloseTo(SONIC_CONE_MAX_SIN_ALPHA, 6);
    expect(transonic.condensationAlpha).toBeGreaterThan(0);

    // Vacuum -> strictly 0 coneHalfAngleRad and condensationAlpha regardless of Mach ratio.
    const vacuum = computeSonicConeTelemetry(1_500, 35_000, 0, 1.0, 3);
    expect(vacuum.machRatio).toBeGreaterThan(4);
    expect(vacuum.coneHalfAngleRad).toBe(0);
    expect(vacuum.condensationAlpha).toBe(0);

    // Atmospheric Mach-1 crossing fires sonicBoomTriggered once and spikes shockPulse.
    const state = createCraftManeuverState('ship');
    const pre = stepCraftManeuvers(
      state,
      { boostHeld: true, speedMps: 310, altitudeM: 0, altAglM: 200, airDensity: 1.0 },
      1 / 60,
    );
    expect(pre.sonicBoomTriggered).toBe(false);

    const boom = stepCraftManeuvers(
      state,
      { boostHeld: true, speedMps: 360, altitudeM: 0, altAglM: 200, airDensity: 1.0 },
      1 / 60,
    );
    expect(boom.sonicBoomTriggered).toBe(true);
    expect(boom.shockPulse).toBeGreaterThanOrEqual(0.95);
    expect(boom.coneHalfAngleRad).toBeGreaterThan(0);

    const after = stepCraftManeuvers(
      state,
      { boostHeld: true, speedMps: 400, altitudeM: 0, altAglM: 200, airDensity: 1.0 },
      1 / 60,
    );
    expect(after.sonicBoomTriggered).toBe(false);

    // Mach-1 crossing in vacuum must NOT trigger atmospheric sonic boom.
    const vacState = createCraftManeuverState('ship');
    stepCraftManeuvers(
      vacState,
      { boostHeld: true, speedMps: 200, altitudeM: 35_000, altAglM: 35_000, airDensity: 0 },
      1 / 60,
    );
    const vacCross = stepCraftManeuvers(
      vacState,
      { boostHeld: true, speedMps: 500, altitudeM: 35_000, altAglM: 35_000, airDensity: 0 },
      1 / 60,
    );
    expect(vacCross.sonicBoomTriggered).toBe(false);
    expect(vacCross.coneHalfAngleRad).toBe(0);
    expect(vacCross.condensationAlpha).toBe(0);
  });

  it('executes barrel-roll evade (with crosswind-shed & reducedMotion comfort) and high-G split-S reversal', () => {
    const state = createCraftManeuverState('ship');
    const profile = getCraftManeuverProfile('ship');

    // Left barrel-roll evade (-1).
    expect(triggerBarrelRoll(state, -1)).toBe(true);
    // Cannot overlap split-S while barrel-rolling.
    expect(triggerSplitSTurn(state, { altAglM: 300 })).toBe(false);

    // Midpoint sample (u = 0.5): peak roll rate, evadeActive, peak crosswindShed, negative lateral dodge.
    const mid = stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 240, altitudeM: 400, altAglM: 250, airDensity: 0.95 },
      profile.barrelRollDurationS * 0.5,
    );
    expect(mid.evadeActive).toBe(true);
    expect(mid.crosswindShed).toBeCloseTo(profile.barrelRollCrosswindShed, 3);
    expect(mid.lateralDodgeMps).toBeCloseTo(-profile.barrelRollLateralDodgeMps, 3);
    expect(mid.rollAngleRad).toBeCloseTo(-Math.PI, 3);
    expect(mid.rollRateRadS).toBeLessThan(-10);

    // Verify reducedMotion comfort clamps visual roll while keeping full evade & crosswind-shed.
    const reducedState = createCraftManeuverState('ship');
    triggerBarrelRoll(reducedState, 1);
    const midReduced = stepCraftManeuvers(
      reducedState,
      {
        boostHeld: false,
        speedMps: 240,
        altitudeM: 400,
        altAglM: 250,
        airDensity: 0.95,
        reducedMotion: true,
      },
      profile.barrelRollDurationS * 0.5,
    );
    expect(Math.abs(midReduced.rollAngleRad)).toBeLessThanOrEqual(REDUCED_MOTION_MANEUVER_ROLL_RAD);
    expect(midReduced.evadeActive).toBe(true);
    expect(midReduced.crosswindShed).toBeCloseTo(profile.barrelRollCrosswindShed, 3);
    expect(midReduced.lateralDodgeMps).toBeCloseTo(profile.barrelRollLateralDodgeMps, 3);

    // Finish barrel roll -> resets neutral kinematics & awards barrel-evade combo event.
    const doneRoll = stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 240, altitudeM: 400, altAglM: 250, airDensity: 0.95 },
      profile.barrelRollDurationS * 0.55,
    );
    expect(doneRoll.evadeActive).toBe(false);
    expect(doneRoll.crosswindShed).toBe(0);
    expect(doneRoll.comboEvent).toBe('barrel-evade');
    expect(state.combo.totalBarrelEvades).toBe(1);

    // High-G Split-S rejects unsafe low AGL (< splitSMinAglM = 60 m for ship).
    expect(triggerSplitSTurn(state, { altAglM: 25 })).toBe(false);
    // Succeeds with safe clearance.
    expect(triggerSplitSTurn(state, { altAglM: 250 })).toBe(true);

    const midSplit = stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 300, altitudeM: 400, altAglM: 250, airDensity: 0.95 },
      profile.splitSDurationS * 0.5,
    );
    expect(midSplit.gLoad).toBeCloseTo(profile.splitSMaxGLoad, 2);
    expect(midSplit.pitchPullRateRadS).toBeGreaterThan(2);
    expect(midSplit.yawFlipProgress).toBeGreaterThan(0.2);
    expect(midSplit.yawFlipProgress).toBeLessThan(0.8);

    const doneSplit = stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 300, altitudeM: 400, altAglM: 250, airDensity: 0.95 },
      profile.splitSDurationS * 0.55,
    );
    expect(doneSplit.yawFlipProgress).toBe(1);
    expect(doneSplit.bonusForwardSpeedMps).toBeCloseTo(profile.splitSExitBurstMps, 3);
    expect(doneSplit.comboEvent).toBe('split-s-turn');
    expect(state.combo.totalSplitSTurns).toBe(1);
  });

  it('converts rising thermal updrafts during boost into a Thermal Slingshot recharge, vent & speed burst', () => {
    const state = createCraftManeuverState('flycycle');
    const profile = getCraftManeuverProfile('flycycle');

    // Start partially drained and warm.
    state.overdrive.energy = 0.4;
    state.overdrive.heat = 0.65;

    // Entering strong rising thermal without boost must NOT trigger slingshot.
    const noBoost = stepCraftManeuvers(
      state,
      {
        boostHeld: false,
        speedMps: 75,
        altitudeM: 120,
        altAglM: 80,
        airDensity: 0.98,
        thermalUpdraftMps: 5.5,
      },
      1 / 60,
    );
    expect(noBoost.slingshotTriggered).toBe(false);

    // Boosting into the rising thermal column ignites Thermal Slingshot!
    const energyBefore = state.overdrive.energy;
    const heatBefore = state.overdrive.heat;
    const sling = stepCraftManeuvers(
      state,
      {
        boostHeld: true,
        speedMps: 95,
        altitudeM: 120,
        altAglM: 80,
        airDensity: 0.98,
        thermalUpdraftMps: 5.5,
      },
      1 / 60,
    );
    expect(sling.slingshotTriggered).toBe(true);
    expect(sling.comboEvent).toBe('thermal-slingshot');
    expect(sling.overdriveTier).toBe(3);
    expect(sling.bonusForwardSpeedMps).toBeGreaterThan(profile.slingshotSpeedBurstMps * 0.9);
    expect(sling.shockPulse).toBeGreaterThanOrEqual(0.85);
    expect(state.overdrive.energy).toBeGreaterThan(energyBefore);
    expect(state.overdrive.heat).toBeLessThan(heatBefore);
    expect(state.combo.totalSlingshots).toBe(1);

    // Immediate next tick respects slingshotCooldownS.
    const next = stepCraftManeuvers(
      state,
      {
        boostHeld: true,
        speedMps: 115,
        altitudeM: 120,
        altAglM: 80,
        airDensity: 0.98,
        thermalUpdraftMps: 5.5,
      },
      1 / 60,
    );
    expect(next.slingshotTriggered).toBe(false);

    // Vacuum prevents atmospheric Thermal Slingshot even with spoofed updraft.
    const vacState = createCraftManeuverState('ship');
    const vacOut = stepCraftManeuvers(
      vacState,
      {
        boostHeld: true,
        speedMps: 600,
        altitudeM: 35_000,
        altAglM: 35_000,
        airDensity: 0,
        thermalUpdraftMps: 10,
      },
      1 / 60,
    );
    expect(vacOut.slingshotTriggered).toBe(false);
  });

  it('detects wrap-safe boost-gate passes across s = 0 / C and chains gates, canyon skims & slingshots up to 8x', () => {
    const circumferenceM = 20_480;
    const gateAtSeam: BoostGateTarget = {
      id: 7,
      pos: fromAbsS(0, circumferenceM, 100, 250),
      radiusM: 40,
      fwdS: 1,
      fwdU: 0,
    };

    // Crossing from s = C - 12 m to s = +12 m right through the centre across s = 0 / C wrap seam!
    const prevPos = fromAbsS(circumferenceM - 12, circumferenceM, 100, 250);
    const currPos = fromAbsS(12, circumferenceM, 100, 250);
    const bullseye = checkBoostGatePass(prevPos, currPos, gateAtSeam, circumferenceM);
    expect(bullseye.passed).toBe(true);
    expect(bullseye.centerAccuracy).toBeCloseTo(1, 5);
    expect(bullseye.radialErrorM).toBeCloseTo(0, 5);

    // Passing off-centre inside radius (offset 20 m of 40 m radius -> accuracy 0.5).
    const halfOff = checkBoostGatePass(
      fromAbsS(circumferenceM - 12, circumferenceM, 120, 250),
      fromAbsS(12, circumferenceM, 120, 250),
      gateAtSeam,
      circumferenceM,
    );
    expect(halfOff.passed).toBe(true);
    expect(halfOff.centerAccuracy).toBeCloseTo(0.5, 4);

    // Passing outside radius (offset 55 m > 40 m -> miss).
    const miss = checkBoostGatePass(
      fromAbsS(circumferenceM - 12, circumferenceM, 155, 250),
      fromAbsS(12, circumferenceM, 155, 250),
      gateAtSeam,
      circumferenceM,
    );
    expect(miss.passed).toBe(false);

    // Antipode crossing on opposite side of ring must NEVER trigger a phantom gate pass!
    const antipodePrev = fromAbsS(circumferenceM * 0.5 - 12, circumferenceM, 100, 250);
    const antipodeCurr = fromAbsS(circumferenceM * 0.5 + 12, circumferenceM, 100, 250);
    expect(checkBoostGatePass(antipodePrev, antipodeCurr, gateAtSeam, circumferenceM).passed).toBe(
      false,
    );

    // Stationary at gate plane must not trigger a pass.
    const atGate = fromAbsS(0, circumferenceM, 100, 250);
    expect(checkBoostGatePass(atGate, atGate, gateAtSeam, circumferenceM).passed).toBe(false);

    // Chain boost gates + canyon skims + thermal slingshot up to 8x cap and verify decay & bestScore.
    const state = createCraftManeuverState('ship');
    const profile = getCraftManeuverProfile('ship');

    // Pass gate 1 (and confirm immediate duplicate on same gate ID is ignored).
    expect(recordBoostGatePass(state, 1, 1.0)).toBe(true);
    expect(recordBoostGatePass(state, 1, 1.0)).toBe(false);
    expect(state.combo.multiplier).toBe(1);
    expect(state.combo.totalGatesCleared).toBe(1);

    // Pass gates 2, 3, 4 -> climbs to 4x.
    expect(recordBoostGatePass(state, 2, 0.8)).toBe(true);
    expect(recordBoostGatePass(state, 3, 0.9)).toBe(true);
    expect(recordBoostGatePass(state, 4, 1.0)).toBe(true);
    expect(state.combo.multiplier).toBe(4);

    // Sustained canyon skim (agl = 20 < 35 m, speed = 150 > 90 m/s) for 4 * 0.75 s = 3.0 s -> reaches 8x cap!
    let skimAwardCount = 0;
    for (let i = 0; i < 65; i++) {
      const out = stepCraftManeuvers(
        state,
        {
          boostHeld: false,
          speedMps: CANYON_SKIM_MIN_SPEED_MPS + 60,
          altitudeM: 120,
          altAglM: CANYON_SKIM_MAX_AGL_M - 15,
          airDensity: 0.98,
        },
        0.05,
      );
      if (out.comboEvent === 'canyon-skim') skimAwardCount += 1;
    }
    expect(skimAwardCount).toBeGreaterThanOrEqual(4);
    expect(state.combo.multiplier).toBe(MANEUVER_COMBO_MAX_MULTIPLIER);
    expect(state.combo.bestComboMultiplier).toBe(MANEUVER_COMBO_MAX_MULTIPLIER);

    // Passing additional gates stays clamped at 8x and grants speedMultiplier combo momentum.
    expect(recordBoostGatePass(state, 5, 1.0)).toBe(true);
    expect(state.combo.multiplier).toBe(MANEUVER_COMBO_MAX_MULTIPLIER);
    const boostedAt8x = stepCraftManeuvers(
      state,
      { boostHeld: true, speedMps: 500, altitudeM: 200, altAglM: 150, airDensity: 0.96 },
      1 / 60,
    );
    expect(boostedAt8x.speedMultiplier).toBeGreaterThan(profile.overdriveSpeedMultiplier + 0.1);

    const peakScore = state.combo.score;
    const peakChainScore = state.combo.chainScore;
    expect(peakScore).toBeGreaterThan(5_000);
    expect(state.combo.bestScore).toBe(peakScore);

    // Let combo decay cleanly after comboDecayDurationS without events.
    stepCraftManeuvers(
      state,
      { boostHeld: false, speedMps: 40, altitudeM: 300, altAglM: 300, airDensity: 0.95 },
      profile.comboDecayDurationS + 0.2,
    );
    expect(state.combo.multiplier).toBe(1);
    expect(state.combo.chainCount).toBe(0);
    expect(state.combo.chainScore).toBe(0);
    expect(state.combo.score).toBe(peakScore);
    expect(state.combo.bestScore).toBe(peakScore);
    expect(state.combo.bestChainScore).toBe(peakChainScore);

    // Soft reset preserves bestScore/bestComboMultiplier; hard reset wipes them.
    resetCraftManeuverState(state);
    expect(state.combo.score).toBe(0);
    expect(state.combo.bestScore).toBe(peakScore);
    expect(state.combo.bestComboMultiplier).toBe(MANEUVER_COMBO_MAX_MULTIPLIER);

    resetCraftManeuverState(state, { preserveBest: false });
    expect(state.combo.bestScore).toBe(0);
    expect(state.combo.bestComboMultiplier).toBe(1);
  });

  it('is bit-for-bit deterministic and resilient to NaN, Infinity, -0, and invalid inputs', () => {
    const runSequence = () => {
      const s = createCraftManeuverState('ship');
      const out = createManeuverStepOutput();
      for (let i = 0; i < 180; i++) {
        if (i === 10) triggerBoostPulse(s);
        if (i === 40) triggerBarrelRoll(s, -1);
        if (i === 95) recordBoostGatePass(s, 3, 0.85);
        if (i === 120) triggerSplitSTurn(s, { altAglM: 220 });
        stepCraftManeuversInto(
          s,
          {
            boostHeld: i < 70 || (i >= 100 && i < 150),
            speedMps: 180 + i * 3,
            altitudeM: 300 + i * 10,
            altAglM: i >= 50 && i < 110 ? 22 : 220,
            airDensity: 0.92,
            thermalUpdraftMps: i === 25 ? 6.0 : 0,
          },
          1 / 60,
          out,
        );
      }
      return { state: s, out };
    };

    const a = runSequence();
    const b = runSequence();
    expect(a.state).toEqual(b.state);
    expect(a.out).toEqual(b.out);

    // Poisoned inputs & non-finite state recovery.
    const bad = createCraftManeuverState('invalid' as 'ship');
    expect(bad.tier).toBe('ship');
    bad.overdrive.heat = Number.NaN;
    bad.overdrive.energy = Number.POSITIVE_INFINITY;
    bad.sonic.shockPulse = Number.NEGATIVE_INFINITY;

    const badOut = stepCraftManeuvers(
      bad,
      {
        boostHeld: true,
        speedMps: Number.NaN,
        altitudeM: -0,
        altAglM: Number.NEGATIVE_INFINITY,
        airDensity: Number.POSITIVE_INFINITY,
        thermalUpdraftMps: Number.NaN,
      },
      -0.5,
    );
    assertNoNegZeroOrNonFinite(badOut as unknown as Record<string, unknown>);
    assertNoNegZeroOrNonFinite(bad.overdrive as unknown as Record<string, unknown>);
    assertNoNegZeroOrNonFinite(bad.aerobatic as unknown as Record<string, unknown>);
    assertNoNegZeroOrNonFinite(bad.sonic as unknown as Record<string, unknown>);

    const hugeDtOut = stepCraftManeuvers(
      bad,
      {
        boostHeld: true,
        speedMps: Number.POSITIVE_INFINITY,
        altitudeM: Number.NaN,
        altAglM: -0,
        airDensity: -0,
        thermalUpdraftMps: Number.POSITIVE_INFINITY,
        boostPulsePressed: true,
        barrelRollDir: -1,
        splitSPressed: true,
      },
      Number.POSITIVE_INFINITY,
    );
    assertNoNegZeroOrNonFinite(hugeDtOut as unknown as Record<string, unknown>);

    const badPos: RingPos = { ts0: Number.NaN, s: 0, u: 0, h: 0 };
    const goodPos: RingPos = { ts0: 0, s: 10, u: 0, h: 100 };
    const badGate: BoostGateTarget = {
      id: 1,
      pos: goodPos,
      radiusM: Number.NaN,
      fwdS: Number.NaN,
      fwdU: 0,
    };
    expect(checkBoostGatePass(badPos, goodPos, badGate, 20_480).passed).toBe(false);
    expect(checkBoostGatePass(goodPos, goodPos, badGate, -10).passed).toBe(false);
  });

  it('meets Rule-9 10x stepCraftManeuversInto frame budget (1,000 zero-alloc ticks < 10.0 ms)', async () => {
    const state = createCraftManeuverState('ship');
    const out = createManeuverStepOutput();
    const input = {
      boostHeld: true,
      speedMps: 520,
      altitudeM: 2_400,
      altAglM: 24,
      airDensity: 0.78,
      thermalUpdraftMps: 4.5,
    };

    const budget = await measureBudget(
      () => {
        for (let i = 0; i < 1_000; i++) {
          if (i % 180 === 0) triggerBoostPulse(state);
          if (i % 240 === 60) triggerBarrelRoll(state, (i & 1) === 0 ? 1 : -1);
          stepCraftManeuversInto(state, input, 1 / 60, out);
        }
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );
    // Real budget: 1.0 ms per 1,000 ticks (~1.0 us/tick); Rule-9 10x CI cap: 10.0 ms.
    console.log(
      `stepCraftManeuversInto (1000 ticks): ${budget.normalisedMs.toFixed(3)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 1.0 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(10.0);
  });

  it('excludes Option B glass-bay boost gates, handles huge safe-integer ts0 gate crossings, and guards nullish/backward-time inputs', () => {
    const circumferenceM = 20_480;
    const optionB = {
      circumferenceM,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const optionBDefaulted = { ...optionB, bands: undefined };
    const optionBNaN = { ...optionB, bands: Number.NaN };
    const optionA = { ...optionB, bands: 1, generator: 'oneill-banded-v1' as const };
    const openRing = { circumferenceM, ends: 'rim' as const };

    expect(resolveManeuverOptionBBandPairs(optionB)).toBe(3);
    expect(resolveManeuverOptionBBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveManeuverOptionBBandPairs(optionBNaN)).toBe(3);
    expect(resolveManeuverOptionBBandPairs(optionA)).toBe(0);
    expect(resolveManeuverOptionBBandPairs(openRing)).toBe(0);
    expect(resolveManeuverOptionBBandPairs(null)).toBe(0);

    const periodM = circumferenceM / 3;
    const landAbsS = periodM * 0.25;
    const glassAbsS = periodM * 0.75;
    const landPos = fromAbsS(landAbsS, circumferenceM, 0, 200);
    const glassPos = fromAbsS(glassAbsS, circumferenceM, 0, 200);

    expect(isManeuverPosOnOptionBWindow(optionB, landPos, MANEUVER_OPTION_B_WINDOW_MARGIN)).toBe(
      false,
    );
    expect(isManeuverPosOnOptionBWindow(optionB, glassPos)).toBe(true);
    expect(isManeuverPosOnOptionBWindow(optionA, glassPos)).toBe(false);

    // 1. Optional ring check excludes Option B glass-bay gates while allowing land-strip gates.
    const glassGate: BoostGateTarget = { id: 21, pos: glassPos, radiusM: 40, fwdS: 1, fwdU: 0 };
    const landGate: BoostGateTarget = { id: 22, pos: landPos, radiusM: 40, fwdS: 1, fwdU: 0 };
    expect(
      checkBoostGatePass(
        fromAbsS(glassAbsS - 12, circumferenceM, 0, 200),
        fromAbsS(glassAbsS + 12, circumferenceM, 0, 200),
        glassGate,
        circumferenceM,
        optionB,
      ).passed,
    ).toBe(false);
    expect(
      checkBoostGatePass(
        fromAbsS(landAbsS - 12, circumferenceM, 0, 200),
        fromAbsS(landAbsS + 12, circumferenceM, 0, 200),
        landGate,
        circumferenceM,
        optionB,
      ).passed,
    ).toBe(true);

    // 2. Overflow-safe wrap handles huge safe-integer ts0 gate crossings cleanly.
    const tilesPerRing = Math.round(circumferenceM / 64);
    const shiftTiles = tilesPerRing * 1_000_000;
    const prevBase = fromAbsS(landAbsS - 12, circumferenceM, 0, 200);
    const currBase = fromAbsS(landAbsS + 12, circumferenceM, 0, 200);
    const hugePrev: RingPos = { ...prevBase, ts0: prevBase.ts0 + shiftTiles };
    const hugeCurr: RingPos = { ...currBase, ts0: currBase.ts0 + shiftTiles };
    expect(Math.abs(wrapManeuverAbsS(hugePrev, circumferenceM) - (landAbsS - 12))).toBeLessThan(
      1e-6,
    );
    const hugePass = checkBoostGatePass(hugePrev, hugeCurr, landGate, circumferenceM, optionB);
    expect(hugePass.passed).toBe(true);
    expect(hugePass.centerAccuracy).toBeCloseTo(1, 5);

    // 3. NaN/backward timestamps in recordBoostGatePass never poison lockout, and nullish calls never throw.
    const st = createCraftManeuverState('ship');
    st.totalTimeS = Number.NaN;
    expect(recordBoostGatePass(st, 9, 0.9)).toBe(true);
    expect(recordBoostGatePass(st, 9, 0.9)).toBe(false);
    st.totalTimeS = -5; // backward rebase clears stale lockout
    expect(recordBoostGatePass(st, 9, 0.9)).toBe(true);

    const nullState = null as unknown as ReturnType<typeof createCraftManeuverState>;
    expect(triggerBoostPulse(nullState)).toBe(false);
    expect(triggerBarrelRoll(nullState, 1)).toBe(false);
    expect(triggerSplitSTurn(nullState)).toBe(false);
    expect(recordBoostGatePass(nullState, 1)).toBe(false);
    expect(() => resetCraftManeuverState(nullState)).not.toThrow();
    expect(
      checkBoostGatePass(
        null as unknown as RingPos,
        currBase,
        null as unknown as BoostGateTarget,
        circumferenceM,
      ).passed,
    ).toBe(false);
    expect(
      computeCoolingRatePerS(
        null as unknown as ReturnType<typeof getCraftManeuverProfile>,
        100,
        1,
        false,
      ),
    ).toBeGreaterThan(0);

    // 4. Sparse/nullish batch slots are safely skipped while valid slots step cleanly.
    const validSt = createCraftManeuverState('ship');
    const validOut = createManeuverStepOutput();
    const validIn = {
      boostHeld: true,
      speedMps: 420,
      altitudeM: 500,
      altAglM: 120,
      airDensity: 0.95,
    };
    expect(() =>
      stepCraftManeuversBatch(
        [nullState, validSt],
        [null as unknown as typeof validIn, validIn],
        1 / 60,
        [null as unknown as typeof validOut, validOut],
      ),
    ).not.toThrow();
    expect(validOut.boostEffective).toBe(true);
    expect(validSt.totalTimeS).toBeGreaterThan(0);
  });
});
