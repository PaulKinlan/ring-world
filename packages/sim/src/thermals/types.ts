// Ringworld-native thermal physics & MV2 glider contracts (docs/tasks/sim-ring-thermals.md, Refs #173).
// Strictly gated behind `?flags=ring-thermals` with zero `@arcward/core` changes.
import type { Feature, RingPos } from '@arcward/core';

/** Feature flag enabling ring thermal fields, MV2 glider soaring, and the variometer HUD. */
export const RING_THERMALS_FLAG = 'ring-thermals';

/** Dominant thermal source kind contributing to lift at a point. */
export type ThermalSourceKind = 'none' | 'terminator' | 'spire' | 'cascade' | 'waterfall';

/** Local terminator thermal phase driven by `@arcward/light`'s penumbra gradient. */
export type TerminatorPhase = 'none' | 'dawn' | 'dusk';

/** Columnar thermal source kinds collected into the cached local thermal field. */
export type ThermalColumnKind = 'spire' | 'cascade' | 'waterfall';

/** One deterministic columnar uplift source anchored in ring coordinates. */
export interface ThermalColumn {
  /** Stable deterministic id (`spire:*`, `cascade:*`, `waterfall:*`). */
  id: string;
  kind: ThermalColumnKind;
  /** Base position of the column in normalised float64 ring coordinates. */
  pos: RingPos;
  /** Characteristic horizontal half-width radius, metres. */
  radiusM: number;
  /** Effective vertical column height above `pos.h`, metres. */
  heightM: number;
  /** Peak vertical updraft velocity at column core before condition/density scaling, m/s. */
  peakLiftMps: number;
  /** Ring-condition attenuation multiplier in `(0, 1]`. */
  conditionScale: number;
}

/**
 * Reusable scratch struct holding the evaluated thermal field at a point (zero per-tick allocations).
 */
export interface ThermalSample {
  /** Combined vertical thermal velocity clamped to `[minTotalLiftMps, maxTotalLiftMps]`, m/s. */
  liftMps: number;
  /** Ambient horizontal surge along `+s` (spinward terminator tailwind), m/s. */
  surgeS: number;
  /** Ambient horizontal surge along `+u` (across-ring), m/s. */
  surgeU: number;
  /** Contribution from dawn/dusk terminator penumbra, m/s. */
  terminatorLiftMps: number;
  /** Contribution from Builder Spire columns (`peak`/`ridge`), m/s. */
  spireLiftMps: number;
  /** Combined contribution from rim-cascade plumes and waterfall mist, m/s. */
  cascadeLiftMps: number;
  /** Largest active thermal contributor at this point (`'none'` in calm air). */
  dominantSource: ThermalSourceKind;
  /** Normalised thermal intensity in `[0, 1]` for HUD/audio telemetry. */
  intensity: number;
  /** Active terminator phase (`'dawn'`, `'dusk'`, or `'none'`). */
  terminatorPhase: TerminatorPhase;
  /** Relative atmospheric density at sample height (`0` on vacuum rings or above slab top). */
  airDensity: number;
  /** Stationary apparent gravity at sample height, in Earth `g`. */
  effectiveG: number;
}

/** Mutable MV2 glider state updated in place by `stepThermalGlide` (zero per-tick allocations). */
export interface GliderState {
  /** True while the MV2 glider is deployed and controlling the walking view. */
  active: boolean;
  /** Foot-level ring position in normalised float64 coordinates. */
  pos: RingPos;
  /** Velocity along `+s` (spinward), m/s. */
  velS: number;
  /** Velocity along `+u` (across ring), m/s. */
  velU: number;
  /** Velocity along `+h` (toward spin axis / up), m/s. */
  velH: number;
  /** Horizontal airspeed relative to ambient surge wind, m/s. */
  airspeedMps: number;
  /** Height above terrain/water surface, metres. */
  altAglM: number;
  /** Comfort-clamped visual bank angle, radians. */
  rollRad: number;
  /** Latest sampled vertical thermal lift, m/s. */
  liftMps: number;
  /** Latest dominant thermal source. */
  dominantSource: ThermalSourceKind;
  /** Live apparent gravity including spin & velocity unloading, in Earth `g`. */
  effectiveG: number;
  /** True on a deploy, touchdown, or external teleport discontinuity. */
  discontinuity: boolean;
}

/** Per-tick pilot inputs for `stepThermalGlide`. */
export interface GliderControls {
  /** Forward/back pitch trim in `[-1, 1]` (`+1` speed up / pitch down, `-1` flare / slow). */
  forward: number;
  /** Lateral turn/bank input in `[-1, 1]` (`+1` right). */
  strafe: number;
  /** Flare / minimum-sink input (e.g. jump held). */
  flare: boolean;
  /** Speed-up / dive input (e.g. crouch held). */
  dive: boolean;
  /** View heading in local `(s, u)` frame, radians (`0 = +s`, `+pi/2 = +u`). */
  yaw: number;
  /** View pitch, radians (up positive). */
  pitch: number;
  /** Comfort roll attenuation flag (`0.25x` max bank when enabled). */
  reducedMotion?: boolean;
}

/** Provisional tuning parameters for ring thermal engines and MV2 glider dynamics. */
export interface ThermalTuning {
  readonly terminatorMaxDawnLiftMps: number;
  readonly terminatorMaxDuskSinkMps: number;
  readonly terminatorMaxSurgeMps: number;
  readonly terminatorCeilingScaleH: number;
  readonly terminatorMinCeilingM: number;
  readonly terminatorMaxCeilingM: number;
  readonly spireQueryRadiusM: number;
  readonly spireRefreshDistM: number;
  readonly spireMinScore: number;
  readonly spireMinRadiusM: number;
  readonly spireMaxRadiusM: number;
  readonly spireMinHeightM: number;
  readonly spireMaxHeightM: number;
  readonly spireMinLiftMps: number;
  readonly spireMaxLiftMps: number;
  readonly spireEmAssistFloor: number;
  readonly rimCascadeBandM: number;
  readonly rimCascadeMaxBandWidthFraction: number;
  readonly rimCascadeSpacingM: number;
  readonly rimCascadeRadiusM: number;
  readonly rimCascadeMaxHeightM: number;
  readonly rimCascadePeakLiftMps: number;
  readonly rimCascadeMinOceanFraction: number;
  readonly waterfallRadiusScale: number;
  readonly waterfallMinRadiusM: number;
  readonly waterfallMaxRadiusM: number;
  readonly waterfallHeightM: number;
  readonly waterfallPeakLiftMps: number;
  readonly minTotalLiftMps: number;
  readonly maxTotalLiftMps: number;
  readonly gliderMinSpeedMps: number;
  readonly gliderCruiseSpeedMps: number;
  readonly gliderMaxSpeedMps: number;
  readonly gliderNominalLD: number;
  readonly gliderMinDeployAglM: number;
  readonly gliderMaxComfortRollRad: number;
  readonly gliderReducedMotionRollScale: number;
}

/** Optional custom notable-feature provider for deterministic tests and headless tooling. */
export type ThermalFeatureSource = (pos: RingPos, radiusM: number) => readonly Feature[];
