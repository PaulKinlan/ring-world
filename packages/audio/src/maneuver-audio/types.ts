// Types and constants for procedural supersonic Mach N-wave boom, boost overdrive
// afterburner / barrel-roll whoosh, and acoustic-wing flycycle patrol ion-choir audio
// (`packages/audio/src/maneuver-audio/`).

/** Standard sea-level speed of sound (m/s) used when deriving Mach from `speedMps`. */
export const MANEUVER_SPEED_OF_SOUND_MPS = 343;

/** Supersonic Mach crossing threshold that triggers an N-wave sonic boom. */
export const MANEUVER_MACH_BOOM_TRIGGER = 1.02;

/** Subsonic Mach hysteresis threshold required to re-arm the sonic boom trigger. */
export const MANEUVER_MACH_BOOM_REARM = 0.9;

/** Minimum cooldown in seconds between consecutive supersonic N-wave booms. */
export const MANEUVER_BOOM_COOLDOWN_S = 1.25;

/** Lower Mach bound of the transonic cabin pressure rumble band. */
export const MANEUVER_TRANSONIC_START_MACH = 0.85;

/** Upper Mach bound of the transonic cabin pressure rumble band. */
export const MANEUVER_TRANSONIC_END_MACH = 1.05;

/** Atmospheric density cutoff at or below which aerodynamic layers stay strictly silent. */
export const MANEUVER_VACUUM_DENSITY_CUTOFF = 0.01;

/** Maximum flycycle patrol audibility radius in metres (`>= 450 m` => strictly `0` gain). */
export const MANEUVER_FLYCYCLE_MAX_RANGE_M = 450;

/** Crystalline fundamental frequency (D4, Hz) for the flycycle patrol ion-choir. */
export const MANEUVER_FLYCYCLE_BASE_FREQ_HZ = 293.6648;

/** Safe WebAudio frequency clamp bounds (Hz). */
export const MANEUVER_MIN_FREQ_HZ = 20;
export const MANEUVER_MAX_FREQ_HZ = 18_000;

/** Safe WebAudio linear gain clamp ceiling. */
export const MANEUVER_MAX_GAIN = 1;

/** Per-frame flight & patrol telemetry passed to `ManeuverAudioEngine.update()`. */
export interface ManeuverAudioInput {
  /** Current Mach number (`>= 0`). Derived from `speedMps / speedOfSoundMps` if omitted. */
  readonly mach?: number;
  /** Optional airspeed in m/s used when `mach` is omitted. */
  readonly speedMps?: number;
  /** Optional local speed of sound in m/s (`[120, 1200]`, default `343`). */
  readonly speedOfSoundMps?: number;
  /** Relative atmospheric density in `[0, 4]` (`<= 0.01` silences aero layers; default `1`). */
  readonly airDensity?: number;
  /** Boost overdrive turbine throttle intensity in `[0, 1]` (default `0`). */
  readonly boostIntensity?: number;
  /** True while Boost Overdrive surge is engaged. */
  readonly overdriveActive?: boolean;
  /** Signed barrel-roll angular intensity in `[-1, 1]` (drives stereo Doppler sweep). */
  readonly barrelRollRate?: number;
  /** Explicit barrel-roll evade active state. */
  readonly barrelRollActive?: boolean;
  /** Thermal slingshot burst intensity in `[0, 1]` (default `0`). */
  readonly slingshotIntensity?: number;
  /** Distance in metres to the nearest patrolling acoustic-wing flycycle (`>= 450` => `0` gain). */
  readonly nearestRiderDistM?: number;
  /** Signed closing speed in m/s (`> 0` approaching => higher Doppler pitch). */
  readonly closingSpeedMps?: number;
  /** Optional stereo azimuth pan in `[-1, 1]` for the nearest flycycle. */
  readonly riderAzimuthPan?: number;
  /** Count of nearby patrolling flycycles (`0` => strictly `0` choir gain). */
  readonly riderCount?: number;
  /** True while simulation is paused (smoothly gates all gains to `0`). */
  readonly paused?: boolean;
  /** True while audio is muted (smoothly gates all gains to `0`). */
  readonly muted?: boolean;
  /** WCAG `prefers-reduced-motion` calm mode (softens booms/pans & gates choir to `0`). */
  readonly reducedMotion?: boolean;
  /** Master output trim in `[0, 1]` (default `1`). */
  readonly masterGain?: number;
  /** Frame delta time in seconds (`[0, 1]`, default `1 / 60`). */
  readonly dtS?: number;
}

/** Mutable hysteresis & cooldown state tracked without per-frame allocations. */
export interface ManeuverAudioState {
  /** True when ready to trigger a sonic boom upon crossing `>= 1.02` Mach. */
  boomArmed: boolean;
  /** Remaining boom cooldown time in seconds (`0` when ready). */
  boomCooldownS: number;
  /** Total supersonic N-wave booms triggered so far. */
  boomCount: number;
  /** Last sanitized Mach reading. */
  lastMach: number;
  /** Simulation time in seconds of the most recent boom trigger (`-1` if none). */
  lastBoomTimeS: number;
  /** Accumulated simulation time in seconds. */
  elapsedS: number;
}

/** Pre-allocated finite-clamped DSP parameter block produced by `computeManeuverAudioParamsInto`. */
export interface ManeuverAudioParams {
  mach: number;
  boomTriggered: boolean;
  boomIntensity: number;
  boomSubHz: number;
  boomCrackHz: number;
  transonicGain: number;
  transonicFreqHz: number;
  turbineGain: number;
  turbineFreqHz: number;
  turbineFilterHz: number;
  turbineFilterQ: number;
  whooshGain: number;
  whooshFilterHz: number;
  whooshPan: number;
  choirGain: number;
  choirFreqAHz: number;
  choirFreqBHz: number;
  choirFilterHz: number;
  choirPan: number;
  dopplerRatio: number;
  masterGain: number;
}

/** Configuration options for `ManeuverAudioEngine`. */
export interface ManeuverAudioEngineOptions {
  /** Target destination node (defaults to `ctx.destination`). */
  readonly destination?: AudioNode;
  /** Initial master gain trim in `[0, 1]` (default `1`). */
  readonly masterGain?: number;
  /** Exponential smoothing time constant in seconds (`[0.005, 0.25]`, default `0.035`). */
  readonly smoothingTimeS?: number;
  /** Deterministic uint32 PRNG seed for pre-generated white-noise buffer. */
  readonly seed?: number;
}

/** Read-only diagnostic snapshot from `ManeuverAudioEngine.getStats()`. */
export interface ManeuverAudioStats {
  readonly disposed: boolean;
  readonly updates: number;
  readonly boomsTriggered: number;
  readonly boomArmed: boolean;
  readonly lastParams: Readonly<ManeuverAudioParams>;
}

/** Creates a fresh mutable `ManeuverAudioState` with boom hysteresis armed. */
export function createManeuverAudioState(): ManeuverAudioState {
  return {
    boomArmed: true,
    boomCooldownS: 0,
    boomCount: 0,
    lastMach: 0,
    lastBoomTimeS: -1,
    elapsedS: 0,
  };
}

/** Creates a fresh zeroed, finite-safe `ManeuverAudioParams` scratch object. */
export function createEmptyManeuverAudioParams(): ManeuverAudioParams {
  return {
    mach: 0,
    boomTriggered: false,
    boomIntensity: 0,
    boomSubHz: 52,
    boomCrackHz: 1_800,
    transonicGain: 0,
    transonicFreqHz: 60,
    turbineGain: 0,
    turbineFreqHz: 120,
    turbineFilterHz: 320,
    turbineFilterQ: 1.6,
    whooshGain: 0,
    whooshFilterHz: 280,
    whooshPan: 0,
    choirGain: 0,
    choirFreqAHz: MANEUVER_FLYCYCLE_BASE_FREQ_HZ,
    choirFreqBHz: MANEUVER_FLYCYCLE_BASE_FREQ_HZ * 1.4983,
    choirFilterHz: 1_200,
    choirPan: 0,
    dopplerRatio: 1,
    masterGain: 0,
  };
}
