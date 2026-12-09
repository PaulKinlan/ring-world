// Deterministic zero-alloc Niven Ringworld Feline Sky-Rider Formation Tag &
// Supersonic Slingshot Challenge Engine (`packages/sim/src/sky-trials/`).
import { deltaPosS, floorMod } from '@arcward/core';
import {
  SKY_TRIAL_COMBO_WINDOW_S,
  SKY_TRIAL_CYLINDER_CEILING_FRAC,
  SKY_TRIAL_FORMATION_RADIUS_M,
  SKY_TRIAL_FORMATION_REL_SPEED_MPS,
  SKY_TRIAL_MACH_COOLDOWN_S,
  SKY_TRIAL_MACH_REARM,
  SKY_TRIAL_MACH_TRIGGER,
  SKY_TRIAL_MAX_COMBO,
  SKY_TRIAL_SLINGSHOT_RADIUS_M,
  SKY_TRIAL_VACUUM_AIR_DENSITY,
  type SkyRiderWingman,
  type SkyTrialCourse,
  type SkyTrialCourseOptions,
  type SkyTrialGate,
  type SkyTrialMedal,
  type SkyTrialMedalThresholds,
  type SkyTrialSpec,
  type SkyTrialState,
  type SkyTrialStepInput,
  type SkyTrialStepResult,
  type SkyTrialThermal,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

const TWO_PI = Math.PI * 2;
const DEFAULT_SOUND_SPEED_MPS = 340.29;
const MAX_STEP_DT_S = 0.25;

function mixHashU32(seed: number, salt: number): number {
  let h = (seed ^ salt ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hashUnit(seed: number, salt: number): number {
  return mixHashU32(seed, salt) / 0x1_0000_0000;
}

function foldBigSeedU32(seed: bigint): number {
  const lo = Number(seed & 0xffff_ffffn) >>> 0;
  const hi = Number((seed >> 32n) & 0xffff_ffffn) >>> 0;
  return mixHashU32(lo, hi ^ 0x517cc1b7) >>> 0 || 1;
}

/** Resolves effective Option B band pair count (`0` for open/single-band habitats). */
export function resolveTrialBandPairCount(spec: SkyTrialSpec): number {
  if (spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * Projects an arbitrary longitudinal coordinate onto the nearest safe Option B interior land
 * strip (`phase in [0.12, 0.38]`) whenever `bandPairs > 0`, ensuring courses never cross glass
 * window strips (`phase in [0.50, 1.00)`).
 */
export function snapAbsSToLandStrip(
  absSM: number,
  circumferenceM: number,
  bandPairs: number,
): number {
  const wrapped = floorMod(absSM, circumferenceM);
  if (bandPairs <= 0) return wrapped;
  const periodM = circumferenceM / bandPairs;
  const bandIdx = Math.floor(wrapped / periodM);
  const localPhase = floorMod(wrapped / periodM, 1);
  // Safe interior land range within each [0..0.5) land half of the pair.
  if (localPhase >= 0.12 && localPhase <= 0.38) {
    return wrapped;
  }
  const safePhase = localPhase < 0.12 ? 0.12 : localPhase <= 0.65 ? 0.38 : 0.12;
  const targetBand = localPhase > 0.65 ? bandIdx + 1 : bandIdx;
  return floorMod((targetBand + safePhase) * periodM, circumferenceM);
}

function resolveMedalForScore(score: number, thresholds: SkyTrialMedalThresholds): SkyTrialMedal {
  if (score >= thresholds.starlight) return 'starlight';
  if (score >= thresholds.gold) return 'gold';
  if (score >= thresholds.silver) return 'silver';
  if (score >= thresholds.bronze) return 'bronze';
  return 'none';
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Generates a deterministic Sky-Rider Formation Tag & Supersonic Slingshot course on any
 * open ring or closed O'Neill Option B cylinder using pure integer hashing.
 */
export function createSkyTrialCourse(
  spec: SkyTrialSpec,
  seed: bigint = spec.seed,
  opts: SkyTrialCourseOptions = {},
): SkyTrialCourse {
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 20_480;
  const W = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 16_000;
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 3_259.5;
  const isCylinder = spec.ends === 'caps';
  const bandPairs = resolveTrialBandPairCount(spec);
  const maxCeilingM = isCylinder ? R * SKY_TRIAL_CYLINDER_CEILING_FRAC : 18_000;

  const gateCount = Math.max(4, Math.min(24, Math.floor(finiteOr(opts.gateCount, 10))));
  const thermalCount = Math.max(2, Math.min(12, Math.floor(finiteOr(opts.thermalCount, 4))));
  const wingmanCount = Math.max(2, Math.min(8, Math.floor(finiteOr(opts.wingmanCount, 3))));

  const seedU32 = foldBigSeedU32(seed);
  const maxHalfU = isCylinder ? W * 0.38 : W * 0.32;
  const centerS = floorMod(finiteOr(opts.centerAbsSM, 0), C);
  const centerU = clamp(finiteOr(opts.centerUM, 0), -maxHalfU * 0.5, maxHalfU * 0.5);

  const courseSpanM = Math.min(
    C * 0.45,
    isCylinder ? Math.min(12_000, (C / Math.max(1, bandPairs)) * 0.24) : 14_000,
  );
  const minAlt = 90;
  const capAlt = Math.max(minAlt + 40, Math.min(maxCeilingM * 0.92, 650));

  const gates: SkyTrialGate[] = [];
  for (let i = 0; i < gateCount; i++) {
    const frac = (i + 0.5) / gateCount - 0.5;
    const jitterS = (hashUnit(seedU32, i * 17 + 1) - 0.5) * (courseSpanM / gateCount) * 0.28;
    const rawS = centerS + frac * courseSpanM + jitterS;
    const absSM = snapAbsSToLandStrip(rawS, C, bandPairs);
    const waveU =
      Math.sin(i * 0.9 + hashUnit(seedU32, 99) * TWO_PI) * Math.min(950, maxHalfU * 0.55);
    const uM = clamp(centerU + waveU, -maxHalfU, maxHalfU);
    const altT = 0.25 + 0.65 * hashUnit(seedU32, i * 17 + 3);
    const altM = Math.min(maxCeilingM, minAlt + (capAlt - minAlt) * altT);
    const radiusM = isCylinder ? 42 : 52;
    const headingRad = floorMod((hashUnit(seedU32, i * 17 + 5) - 0.5) * 0.35, TWO_PI);
    gates.push({ index: i, absSM, uM, altM, radiusM, headingRad });
  }

  const thermals: SkyTrialThermal[] = [];
  for (let i = 0; i < thermalCount; i++) {
    const frac = (i + 0.5) / thermalCount - 0.5;
    const rawS = centerS + frac * courseSpanM * 0.9 + (hashUnit(seedU32, 401 + i * 11) - 0.5) * 320;
    const absSM = snapAbsSToLandStrip(rawS, C, bandPairs);
    const uM = clamp(
      centerU + (hashUnit(seedU32, 403 + i * 11) - 0.5) * Math.min(1200, maxHalfU),
      -maxHalfU,
      maxHalfU,
    );
    const baseAltM = 40;
    const topAltM = Math.min(maxCeilingM, 520 + hashUnit(seedU32, 407 + i * 11) * 380);
    thermals.push({
      index: i,
      absSM,
      uM,
      baseAltM,
      topAltM,
      radiusM: 120 + hashUnit(seedU32, 409 + i * 11) * 60,
      rechargeRatePerS: 0.32,
    });
  }

  const wingmen: SkyRiderWingman[] = [];
  for (let i = 0; i < wingmanCount; i++) {
    const offsetS = (i - (wingmanCount - 1) * 0.5) * 280;
    const baseAbsSM = snapAbsSToLandStrip(centerS + offsetS, C, bandPairs);
    const baseUM = clamp(
      centerU + (hashUnit(seedU32, 701 + i * 13) - 0.5) * 480,
      -maxHalfU,
      maxHalfU,
    );
    const altM = Math.min(maxCeilingM, 180 + hashUnit(seedU32, 703 + i * 13) * 180);
    const speedMps = 135 + hashUnit(seedU32, 709 + i * 13) * 85;
    wingmen.push({
      index: i,
      baseAbsSM,
      baseUM,
      altM,
      speedMps,
      headingRad: hashUnit(seedU32, 719 + i * 13) * TWO_PI,
      phaseRad: hashUnit(seedU32, 727 + i * 13) * TWO_PI,
    });
  }

  const baseGateTotal = gateCount * 250;
  return {
    seed,
    circumferenceM: C,
    widthM: W,
    radiusM: R,
    isCylinder,
    bandPairs,
    maxCeilingM,
    gates,
    thermals,
    wingmen,
    medalThresholds: {
      bronze: Math.round(baseGateTotal * 0.45),
      silver: Math.round(baseGateTotal * 0.85),
      gold: Math.round(baseGateTotal * 1.45),
      starlight: Math.round(baseGateTotal * 2.15),
    },
  };
}

/** Allocates initial mutable `SkyTrialState` once before running the step loop. */
export function createSkyTrialState(): SkyTrialState {
  return {
    timeS: 0,
    nextGateIndex: 0,
    gatesCleared: 0,
    totalScore: 0,
    comboMultiplier: 1,
    comboTimerS: 0,
    formationLockS: 0,
    totalFormationLockS: 0,
    capacitor01: 1,
    machShockBonuses: 0,
    machArmed: true,
    machCooldownS: 0,
    medal: 'none',
    completed: false,
  };
}

/** Pre-allocates the reusable step result struct for zero-allocation hot stepping. */
export function createSkyTrialStepResult(): SkyTrialStepResult {
  return {
    score: 0,
    medal: 'none',
    comboMultiplier: 1,
    comboTimerS: 0,
    capacitor01: 1,
    formationLocked: false,
    formationLockS: 0,
    nearestWingmanDistM: Number.POSITIVE_INFINITY,
    gatePassed: false,
    nextGateIndex: 0,
    nextGateDistM: Number.POSITIVE_INFINITY,
    inThermal: false,
    machNumber: 0,
    machBonusTriggered: false,
    shakeScale: 0,
    completed: false,
  };
}

/**
 * Advances a `SkyTrialCourse` one simulation step cleanly in-place with zero heap allocations.
 * Seam-safe across `s = 0 / circumferenceM` via `@arcward/core` `deltaPosS`.
 */
export function stepSkyTrialInto(
  course: SkyTrialCourse,
  state: SkyTrialState,
  input: Readonly<SkyTrialStepInput>,
  out: SkyTrialStepResult,
): SkyTrialStepResult {
  const dtS = clamp(finiteOr(input.dtS, 0), 0, MAX_STEP_DT_S);
  const elapsedS = Math.max(0, finiteOr(input.elapsedS, state.timeS));
  const playerS = floorMod(finiteOr(input.playerAbsSM, 0), course.circumferenceM);
  const halfW = course.widthM * 0.5;
  const playerU = clamp(finiteOr(input.playerUM, 0), -halfW, halfW);
  const playerAltM = clamp(finiteOr(input.playerAltM, 0), 0, course.maxCeilingM * 2);
  const speedMps = Math.max(0, finiteOr(input.playerSpeedMps, 0));
  const airDensity = clamp(finiteOr(input.airDensity, 1), 0, 4);
  const speedOfSound = Math.max(60, finiteOr(input.speedOfSoundMps, DEFAULT_SOUND_SPEED_MPS));
  const reducedMotion = Boolean(input.reducedMotion);

  state.timeS += dtS;
  if (state.machCooldownS > 0) {
    state.machCooldownS = Math.max(0, state.machCooldownS - dtS);
  }

  // 1. Combo decay timer.
  if (state.comboTimerS > 0) {
    state.comboTimerS = Math.max(0, state.comboTimerS - dtS);
    if (state.comboTimerS === 0) {
      state.comboMultiplier = 1;
    }
  }

  // 2. Wingman formation proximity & relative speed match.
  let nearestWingDistM = Number.POSITIVE_INFINITY;
  let formationLocked = false;
  for (let i = 0; i < course.wingmen.length; i++) {
    const w = course.wingmen[i];
    if (!w) continue;
    const patrolPhase = elapsedS * 0.25 + w.phaseRad;
    const wRawS = w.baseAbsSM + Math.cos(w.headingRad) * w.speedMps * elapsedS;
    const wS = snapAbsSToLandStrip(wRawS, course.circumferenceM, course.bandPairs);
    const wU = clamp(w.baseUM + Math.sin(patrolPhase) * 90, -halfW * 0.85, halfW * 0.85);
    const ds = deltaPosS(
      { ts0: 0, s: playerS, u: 0, h: 0 },
      { ts0: 0, s: wS, u: 0, h: 0 },
      course.circumferenceM,
    );
    const du = wU - playerU;
    const dh = w.altM - playerAltM;
    const dist = Math.hypot(ds, du, dh);
    if (dist < nearestWingDistM) {
      nearestWingDistM = dist;
    }
    const relSpeed = Math.abs(speedMps - w.speedMps);
    if (
      airDensity > SKY_TRIAL_VACUUM_AIR_DENSITY &&
      dist <= SKY_TRIAL_FORMATION_RADIUS_M &&
      relSpeed <= SKY_TRIAL_FORMATION_REL_SPEED_MPS
    ) {
      formationLocked = true;
    }
  }

  if (formationLocked) {
    state.formationLockS += dtS;
    state.totalFormationLockS += dtS;
    state.totalScore += 140 * state.comboMultiplier * dtS;
    state.comboTimerS = Math.max(state.comboTimerS, 2.5);
  } else {
    state.formationLockS = 0;
  }

  // 3. Thermal updraft capacitor recharge (atmospheric flight only).
  let inThermal = false;
  if (airDensity > SKY_TRIAL_VACUUM_AIR_DENSITY) {
    for (let i = 0; i < course.thermals.length; i++) {
      const th = course.thermals[i];
      if (!th) continue;
      if (playerAltM < th.baseAltM || playerAltM > th.topAltM) continue;
      const ds = deltaPosS(
        { ts0: 0, s: playerS, u: 0, h: 0 },
        { ts0: 0, s: th.absSM, u: 0, h: 0 },
        course.circumferenceM,
      );
      const du = th.uM - playerU;
      const horiz = Math.hypot(ds, du);
      if (horiz <= th.radiusM) {
        inThermal = true;
        state.capacitor01 = clamp(state.capacitor01 + th.rechargeRatePerS * dtS, 0, 1);
        state.totalScore += 55 * dtS;
        if (state.comboTimerS > 0) {
          state.comboTimerS = Math.max(state.comboTimerS, SKY_TRIAL_COMBO_WINDOW_S * 0.65);
        }
        break;
      }
    }
  }

  // 4. Boost-gate progression with seam-safe deltaPosS distance check.
  let gatePassed = false;
  let nextGateDistM = Number.POSITIVE_INFINITY;
  if (!state.completed && state.nextGateIndex < course.gates.length) {
    const gate = course.gates[state.nextGateIndex];
    if (gate) {
      const ds = deltaPosS(
        { ts0: 0, s: playerS, u: 0, h: 0 },
        { ts0: 0, s: gate.absSM, u: 0, h: 0 },
        course.circumferenceM,
      );
      const du = gate.uM - playerU;
      const dh = gate.altM - playerAltM;
      nextGateDistM = Math.hypot(ds, du, dh);
      if (nextGateDistM <= gate.radiusM) {
        gatePassed = true;
        state.gatesCleared += 1;
        state.comboMultiplier = Math.min(SKY_TRIAL_MAX_COMBO, state.comboMultiplier + 0.5);
        state.comboTimerS = SKY_TRIAL_COMBO_WINDOW_S;
        state.totalScore += 250 * state.comboMultiplier;
        state.nextGateIndex += 1;
        if (state.nextGateIndex >= course.gates.length) {
          state.completed = true;
        }
      }
    }
  }

  // 5. Supersonic Mach shockwave pass bonus (with hysteresis + cooldown + vacuum gate).
  const machNumber = airDensity > SKY_TRIAL_VACUUM_AIR_DENSITY ? speedMps / speedOfSound : 0;
  let machBonusTriggered = false;
  if (!state.machArmed && machNumber <= SKY_TRIAL_MACH_REARM) {
    state.machArmed = true;
  }
  if (
    state.machArmed &&
    state.machCooldownS <= 0 &&
    machNumber >= SKY_TRIAL_MACH_TRIGGER &&
    (nearestWingDistM <= SKY_TRIAL_SLINGSHOT_RADIUS_M ||
      nextGateDistM <= SKY_TRIAL_SLINGSHOT_RADIUS_M)
  ) {
    machBonusTriggered = true;
    state.machArmed = false;
    state.machCooldownS = SKY_TRIAL_MACH_COOLDOWN_S;
    state.machShockBonuses += 1;
    state.totalScore += 400 * state.comboMultiplier;
    state.comboTimerS = SKY_TRIAL_COMBO_WINDOW_S;
  }

  const roundedScore = Math.round(state.totalScore);
  state.medal = resolveMedalForScore(roundedScore, course.medalThresholds);

  out.score = roundedScore;
  out.medal = state.medal;
  out.comboMultiplier = state.comboMultiplier;
  out.comboTimerS = state.comboTimerS;
  out.capacitor01 = state.capacitor01;
  out.formationLocked = formationLocked;
  out.formationLockS = state.formationLockS;
  out.nearestWingmanDistM = nearestWingDistM;
  out.gatePassed = gatePassed;
  out.nextGateIndex = state.nextGateIndex;
  out.nextGateDistM = nextGateDistM;
  out.inThermal = inThermal;
  out.machNumber = machNumber;
  out.machBonusTriggered = machBonusTriggered;
  out.shakeScale = reducedMotion
    ? 0
    : machNumber >= SKY_TRIAL_MACH_TRIGGER
      ? 1
      : clamp((machNumber - 0.85) / 0.2, 0, 1);
  out.completed = state.completed;
  return out;
}
