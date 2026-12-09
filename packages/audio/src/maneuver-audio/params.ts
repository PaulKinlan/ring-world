// Deterministic, zero-allocation acoustic parameter synthesis for supersonic Mach N-wave booms,
// transonic cabin rumble, boost overdrive turbine afterburner / barrel-roll & slingshot whoosh,
// and Doppler-shifted acoustic-wing flycycle patrol ion-choir.
import {
  createEmptyManeuverAudioParams,
  createManeuverAudioState,
  MANEUVER_BOOM_COOLDOWN_S,
  MANEUVER_FLYCYCLE_BASE_FREQ_HZ,
  MANEUVER_FLYCYCLE_MAX_RANGE_M,
  MANEUVER_MACH_BOOM_REARM,
  MANEUVER_MACH_BOOM_TRIGGER,
  MANEUVER_MAX_FREQ_HZ,
  MANEUVER_MAX_GAIN,
  MANEUVER_MIN_FREQ_HZ,
  MANEUVER_SPEED_OF_SOUND_MPS,
  MANEUVER_TRANSONIC_END_MACH,
  MANEUVER_TRANSONIC_START_MACH,
  MANEUVER_VACUUM_DENSITY_CUTOFF,
  type ManeuverAudioInput,
  type ManeuverAudioParams,
  type ManeuverAudioState,
} from './types.ts';

function clampFinite(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value <= min) return min;
  if (value >= max) return max;
  return value === 0 ? 0 : value;
}

function clampFreq(hz: number, fallback: number): number {
  return clampFinite(hz, MANEUVER_MIN_FREQ_HZ, MANEUVER_MAX_FREQ_HZ, fallback);
}

function clampGain(g: number): number {
  return clampFinite(g, 0, MANEUVER_MAX_GAIN, 0);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clampFinite((x - edge0) / (edge1 - edge0), 0, 1, 0);
  return t * t * (3 - 2 * t);
}

/**
 * Pure zero-allocation parameter update: mutates `state` (Mach hysteresis & cooldown) and writes
 * strictly finite, safe-clamped WebAudio synthesis targets into `out`.
 */
export function computeManeuverAudioParamsInto(
  input: ManeuverAudioInput | null | undefined,
  state: ManeuverAudioState,
  out: ManeuverAudioParams,
): ManeuverAudioParams {
  const safeInput = input && typeof input === 'object' ? input : undefined;

  const dtS = clampFinite(safeInput?.dtS, 0, 1, 1 / 60);
  state.elapsedS += dtS;
  state.boomCooldownS = Math.max(0, state.boomCooldownS - dtS);

  const speedOfSound = clampFinite(
    safeInput?.speedOfSoundMps,
    120,
    1_200,
    MANEUVER_SPEED_OF_SOUND_MPS,
  );
  let mach = 0;
  if (typeof safeInput?.mach === 'number' && Number.isFinite(safeInput.mach)) {
    mach = clampFinite(safeInput.mach, 0, 20, 0);
  } else if (typeof safeInput?.speedMps === 'number' && Number.isFinite(safeInput.speedMps)) {
    mach = clampFinite(Math.max(0, safeInput.speedMps) / speedOfSound, 0, 20, 0);
  }

  const airDensity = clampFinite(safeInput?.airDensity, 0, 4, 1);
  const aeroFactor =
    airDensity <= MANEUVER_VACUUM_DENSITY_CUTOFF ? 0 : Math.min(1, Math.sqrt(airDensity));

  const silent = Boolean(safeInput?.paused) || Boolean(safeInput?.muted);
  const reducedMotion = Boolean(safeInput?.reducedMotion);
  const masterGain = silent ? 0 : clampFinite(safeInput?.masterGain, 0, MANEUVER_MAX_GAIN, 1);

  // 1. Supersonic Mach N-wave boom with hysteresis (>= 1.02 trigger, <= 0.90 re-arm) + cooldown.
  if (mach <= MANEUVER_MACH_BOOM_REARM) {
    state.boomArmed = true;
  }

  let boomTriggered = false;
  let boomIntensity = 0;
  let boomSubHz = 52;
  let boomCrackHz = 1_800;

  if (
    !silent &&
    masterGain > 0 &&
    aeroFactor > 0 &&
    state.boomArmed &&
    state.boomCooldownS <= 0 &&
    mach >= MANEUVER_MACH_BOOM_TRIGGER
  ) {
    boomTriggered = true;
    state.boomArmed = false;
    state.boomCooldownS = MANEUVER_BOOM_COOLDOWN_S;
    state.boomCount += 1;
    state.lastBoomTimeS = state.elapsedS;

    const machExcess = Math.min(1, Math.max(0, (mach - 1) * 0.5));
    const motionScale = reducedMotion ? 0.55 : 1;
    boomIntensity = clampGain(aeroFactor * (0.72 + 0.28 * machExcess) * motionScale);
    boomSubHz = clampFreq(56 - 14 * machExcess, 52);
    boomCrackHz = clampFreq((reducedMotion ? 1_250 : 1_850) + 950 * machExcess, 1_800);
  }

  // Subtle transonic cabin pressure rumble across Mach 0.85..1.05.
  let transonicGain = 0;
  let transonicFreqHz = 60;
  if (
    !silent &&
    aeroFactor > 0 &&
    mach > MANEUVER_TRANSONIC_START_MACH &&
    mach < MANEUVER_TRANSONIC_END_MACH
  ) {
    const rise = smoothstep(MANEUVER_TRANSONIC_START_MACH, 0.98, mach);
    const fall = 1 - smoothstep(0.98, MANEUVER_TRANSONIC_END_MACH, mach);
    const bell = rise * fall;
    transonicGain = clampGain(bell * aeroFactor * (reducedMotion ? 0.14 : 0.28));
    const bandFrac = clampFinite(
      (mach - MANEUVER_TRANSONIC_START_MACH) /
        (MANEUVER_TRANSONIC_END_MACH - MANEUVER_TRANSONIC_START_MACH),
      0,
      1,
      0,
    );
    transonicFreqHz = clampFreq(48 + 52 * bandFrac, 60);
  }

  // 2. Boost Overdrive turbine afterburner & barrel-roll / thermal slingshot stereo Doppler whoosh.
  const boost = clampFinite(safeInput?.boostIntensity, 0, 1, 0);
  const overdrive = Boolean(safeInput?.overdriveActive);
  const slingshot = clampFinite(safeInput?.slingshotIntensity, 0, 1, 0);
  const rawRoll = clampFinite(safeInput?.barrelRollRate, -1, 1, 0);
  const rollMag = Math.max(Math.abs(rawRoll), safeInput?.barrelRollActive ? 0.55 : 0);

  const turbineDrive = Math.max(boost, overdrive ? 0.72 : 0, slingshot * 0.65);
  const turbineAtmosScale = 0.45 + 0.55 * aeroFactor;
  const turbineGain =
    silent || turbineDrive <= 0.005
      ? 0
      : clampGain(
          (0.06 + 0.26 * turbineDrive + (overdrive ? 0.06 : 0)) *
            turbineAtmosScale *
            (reducedMotion ? 0.7 : 1),
        );
  const turbineFreqHz = clampFreq(
    120 + 280 * turbineDrive + (overdrive ? 95 : 0) + 60 * slingshot,
    120,
  );
  const turbineFilterHz = clampFreq(
    320 + 1_650 * turbineDrive + (overdrive ? 520 : 0) + 420 * slingshot,
    320,
  );
  const turbineFilterQ = clampFinite(1.6 + 2.8 * turbineDrive + (overdrive ? 1.4 : 0), 1, 6.5, 1.6);

  const whooshDrive = Math.min(1, rollMag * 0.85 + slingshot * 0.95);
  const whooshGain =
    silent || aeroFactor === 0 || whooshDrive <= 0.005
      ? 0
      : clampGain(whooshDrive * aeroFactor * (reducedMotion ? 0.15 : 0.34));
  const whooshFilterHz = clampFreq(280 + 2_100 * whooshDrive + 600 * slingshot, 280);
  const whooshPan = silent ? 0 : clampFinite(rawRoll * (reducedMotion ? 0.25 : 0.85), -1, 1, 0);

  // 3. Flycycle Patrol Harmonic Ion-Choir: proximity-attenuated, Doppler-shifted dual-detuned hum.
  // Smoothly gated to strictly 0 gain when distant, paused, muted, or under reducedMotion calm mode.
  const riderCount = Math.floor(clampFinite(safeInput?.riderCount, 0, 16, 0));
  const distM = clampFinite(safeInput?.nearestRiderDistM, 0, 1_000_000, Number.POSITIVE_INFINITY);
  const closingMax = speedOfSound * 0.45;
  const closingSpeed = clampFinite(safeInput?.closingSpeedMps, -closingMax, closingMax, 0);
  const dopplerRatio = clampFinite(
    speedOfSound / Math.max(80, speedOfSound - closingSpeed),
    0.65,
    1.55,
    1,
  );

  let choirGain = 0;
  let choirFilterHz = 1_200;
  let choirPan = 0;
  const choirDetuneSpread = 1 + 0.0035 * Math.min(riderCount, 6);
  const choirFreqAHz = clampFreq(
    MANEUVER_FLYCYCLE_BASE_FREQ_HZ * dopplerRatio,
    MANEUVER_FLYCYCLE_BASE_FREQ_HZ,
  );
  const choirFreqBHz = clampFreq(
    MANEUVER_FLYCYCLE_BASE_FREQ_HZ * 1.4983 * choirDetuneSpread * dopplerRatio,
    MANEUVER_FLYCYCLE_BASE_FREQ_HZ * 1.4983,
  );

  if (
    !silent &&
    !reducedMotion &&
    riderCount > 0 &&
    Number.isFinite(distM) &&
    distM < MANEUVER_FLYCYCLE_MAX_RANGE_M
  ) {
    const prox = 1 - smoothstep(25, MANEUVER_FLYCYCLE_MAX_RANGE_M, distM);
    const crowdScale = 1 + 0.28 * Math.min(1, (riderCount - 1) / 4);
    choirGain = clampGain(Math.min(0.32, prox * prox * 0.25 * crowdScale));
    choirFilterHz = clampFreq(650 + 3_600 * prox, 1_200);
    choirPan = clampFinite(safeInput?.riderAzimuthPan, -1, 1, 0);
  }

  state.lastMach = mach;

  out.mach = mach;
  out.boomTriggered = boomTriggered;
  out.boomIntensity = boomIntensity;
  out.boomSubHz = boomSubHz;
  out.boomCrackHz = boomCrackHz;
  out.transonicGain = transonicGain;
  out.transonicFreqHz = transonicFreqHz;
  out.turbineGain = turbineGain;
  out.turbineFreqHz = turbineFreqHz;
  out.turbineFilterHz = turbineFilterHz;
  out.turbineFilterQ = turbineFilterQ;
  out.whooshGain = whooshGain;
  out.whooshFilterHz = whooshFilterHz;
  out.whooshPan = whooshPan;
  out.choirGain = choirGain;
  out.choirFreqAHz = choirFreqAHz;
  out.choirFreqBHz = choirFreqBHz;
  out.choirFilterHz = choirFilterHz;
  out.choirPan = choirPan;
  out.dopplerRatio = dopplerRatio;
  out.masterGain = masterGain;

  return out;
}

/**
 * Convenience deterministic evaluator returning a fresh `ManeuverAudioParams` snapshot.
 * Hot loops should prefer `computeManeuverAudioParamsInto` for zero per-frame allocations.
 */
export function computeManeuverAudioParams(
  input: ManeuverAudioInput | null | undefined,
  state: ManeuverAudioState = createManeuverAudioState(),
): ManeuverAudioParams {
  return computeManeuverAudioParamsInto(input, state, createEmptyManeuverAudioParams());
}
