// Types, sanitization, and zero-allocation stride/jump/landing cadence model for
// Surface-Material Footsteps & Glider/Flight Aero-Audio (`packages/audio/src/traversal-audio/`).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Registered AudioWorkletProcessor name for `TraversalAudioEngine`. */
export const TRAVERSAL_AUDIO_PROCESSOR_NAME = 'arcward-traversal-audio';

/** Supported surface material acoustic profiles for traversal footsteps & impacts. */
export const TRAVERSAL_SURFACES = [
  'grass',
  'sand',
  'rock',
  'snow',
  'shallow_water',
  'metal',
] as const;

export type TraversalSurface = (typeof TRAVERSAL_SURFACES)[number];

/** Active locomotion regime driving cadence & aerodynamic slipstream voicing. */
export const TRAVERSAL_MODES = ['walk', 'sprint', 'dash', 'glider', 'fly', 'airborne'] as const;

export type TraversalMode = (typeof TRAVERSAL_MODES)[number];

/** One-shot traversal ground-interaction impulse kind. */
export type TraversalImpulseKind = 'step' | 'jump' | 'land';

/** Canonical traversal speed tiers (m/s) matching `@arcward/sim` traversal-feel (`#2347`/`#2467`). */
export const TRAVERSAL_SPEED_BANDS_MPS = {
  walk: 4.0,
  sprint: 9.5,
  dash: 15.0,
} as const;

/** Minimum air density below which vacuum silence is strictly enforced. */
export const TRAVERSAL_VACUUM_DENSITY_CUTOFF = 0.01;

/** Continuous environment, locomotion, and accessibility parameters for `TraversalAudioEngine`. */
export interface TraversalAudioParams {
  /** Relative atmospheric density (`1` Earth sea level, `<= 0.01` vacuum silence). */
  airDensity: number;
  /** Current locomotion mode (`walk`, `sprint`, `dash`, `glider`, `fly`, `airborne`). */
  mode: TraversalMode;
  /** Active ground contact material profile. */
  surface: TraversalSurface;
  /** Whether the explorer is currently grounded. */
  grounded: boolean;
  /** Speed in m/s (horizontal speed when grounded, airspeed when gliding/flying). */
  speedMps: number;
  /** Vertical velocity in m/s (`< 0` dive, `> 0` climb). */
  verticalSpeedMps: number;
  /** Glider/flight roll/bank angle in radians (`[-pi/2, pi/2]`). */
  bankRad: number;
  /** Master output gain trim in `[0, 2]`. */
  gain: number;
  /** Footstep/jump/landing impulse gain trim in `[0, 2]`. */
  footstepGain: number;
  /** Glider/flight aerodynamic slipstream gain trim in `[0, 2]`. */
  aeroGain: number;
  /** WCAG `prefers-reduced-motion`: suppresses rapid stereo/LFO & dive-pitch sweeps. */
  reducedMotion: boolean;
  /** Collapse stereo output to identical mono channels (`outL[i] === outR[i]`). */
  mono: boolean;
  /** Deterministic uint32 seed for procedural noise & micro-variations. */
  seed: number;
}

export const DEFAULT_TRAVERSAL_AUDIO_PARAMS: Readonly<TraversalAudioParams> = {
  airDensity: 1,
  mode: 'walk',
  surface: 'grass',
  grounded: true,
  speedMps: 0,
  verticalSpeedMps: 0,
  bankRad: 0,
  gain: 1,
  footstepGain: 1,
  aeroGain: 1,
  reducedMotion: false,
  mono: false,
  seed: 0x51a7_3c9d,
};

/** One-shot procedural footstep, jump push-off, or landing thud impulse. */
export interface TraversalImpulseTrigger {
  readonly surface: TraversalSurface;
  readonly kind: TraversalImpulseKind;
  /** Normalized impact intensity in `[0.1, 1]`. */
  readonly intensity: number;
  /** Stereo pan in `[-1, 1]` (alternating `±0.16` for strides, `0` for jumps/landings). */
  readonly pan: number;
}

/** Diagnostic stats returned by `TraversalAudioProcessor` / `TraversalAudioEngine`. */
export interface TraversalAudioStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly aeroEnvelope: number;
  readonly peakAbs: number;
}

/** Mutable stride, jump push-off, and landing impact detector state (reused per frame). */
export interface TraversalCadenceState {
  distanceAccumM: number;
  wasGrounded: boolean;
  initialized: boolean;
  prevVerticalSpeedMps: number;
  nextFoot: -1 | 1;
}

/** Per-frame locomotion input fed to `advanceTraversalCadence`. */
export interface TraversalCadenceInput {
  readonly dtS: number;
  readonly horizontalSpeedMps: number;
  readonly verticalSpeedMps: number;
  readonly grounded: boolean;
  readonly surface: TraversalSurface;
}

export const TRAVERSAL_STRIDE_PAN = 0.16;
export const TRAVERSAL_MIN_WALK_SPEED_MPS = 0.45;
export const TRAVERSAL_JUMP_UP_SPEED_MPS = 1.8;
export const TRAVERSAL_LAND_DOWN_SPEED_MPS = 1.6;

export function emptyTraversalAudioParams(): TraversalAudioParams {
  return { ...DEFAULT_TRAVERSAL_AUDIO_PARAMS };
}

export function isTraversalSurface(value: unknown): value is TraversalSurface {
  return typeof value === 'string' && (TRAVERSAL_SURFACES as readonly string[]).includes(value);
}

export function isTraversalMode(value: unknown): value is TraversalMode {
  return typeof value === 'string' && (TRAVERSAL_MODES as readonly string[]).includes(value);
}

export function resolveTraversalSurfaceId(surface: unknown): number {
  if (typeof surface === 'string') {
    const idx = (TRAVERSAL_SURFACES as readonly string[]).indexOf(surface);
    if (idx >= 0) return idx;
  }
  return 0;
}

export function sanitizeTraversalAudioParams(
  input: Readonly<Partial<TraversalAudioParams>> | null | undefined,
  out: TraversalAudioParams,
): TraversalAudioParams {
  const src = input && typeof input === 'object' ? input : DEFAULT_TRAVERSAL_AUDIO_PARAMS;
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_TRAVERSAL_AUDIO_PARAMS.airDensity);
  out.mode = isTraversalMode(src.mode) ? src.mode : DEFAULT_TRAVERSAL_AUDIO_PARAMS.mode;
  out.surface = isTraversalSurface(src.surface)
    ? src.surface
    : DEFAULT_TRAVERSAL_AUDIO_PARAMS.surface;
  out.grounded = Boolean(src.grounded ?? DEFAULT_TRAVERSAL_AUDIO_PARAMS.grounded);
  out.speedMps = clampFinite(src.speedMps, 0, 2000, DEFAULT_TRAVERSAL_AUDIO_PARAMS.speedMps);
  out.verticalSpeedMps = clampFinite(
    src.verticalSpeedMps,
    -400,
    400,
    DEFAULT_TRAVERSAL_AUDIO_PARAMS.verticalSpeedMps,
  );
  out.bankRad = clampFinite(
    src.bankRad,
    -Math.PI * 0.5,
    Math.PI * 0.5,
    DEFAULT_TRAVERSAL_AUDIO_PARAMS.bankRad,
  );
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_TRAVERSAL_AUDIO_PARAMS.gain);
  out.footstepGain = clampFinite(
    src.footstepGain,
    0,
    2,
    DEFAULT_TRAVERSAL_AUDIO_PARAMS.footstepGain,
  );
  out.aeroGain = clampFinite(src.aeroGain, 0, 2, DEFAULT_TRAVERSAL_AUDIO_PARAMS.aeroGain);
  out.reducedMotion = Boolean(src.reducedMotion ?? DEFAULT_TRAVERSAL_AUDIO_PARAMS.reducedMotion);
  out.mono = Boolean(src.mono ?? DEFAULT_TRAVERSAL_AUDIO_PARAMS.mono);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed
      : DEFAULT_TRAVERSAL_AUDIO_PARAMS.seed;
  return out;
}

export function mergeTraversalAudioParams(
  target: TraversalAudioParams,
  patch: Readonly<Partial<TraversalAudioParams>> | null | undefined,
): TraversalAudioParams {
  if (patch && typeof patch === 'object') {
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.mode !== undefined) target.mode = patch.mode;
    if (patch.surface !== undefined) target.surface = patch.surface;
    if (patch.grounded !== undefined) target.grounded = patch.grounded;
    if (patch.speedMps !== undefined) target.speedMps = patch.speedMps;
    if (patch.verticalSpeedMps !== undefined) target.verticalSpeedMps = patch.verticalSpeedMps;
    if (patch.bankRad !== undefined) target.bankRad = patch.bankRad;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.footstepGain !== undefined) target.footstepGain = patch.footstepGain;
    if (patch.aeroGain !== undefined) target.aeroGain = patch.aeroGain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.mono !== undefined) target.mono = patch.mono;
    if (patch.seed !== undefined) target.seed = patch.seed;
  }
  return sanitizeTraversalAudioParams(target, target);
}

export function sanitizeTraversalTrigger(
  raw: Readonly<Partial<TraversalImpulseTrigger>> | null | undefined,
): TraversalImpulseTrigger {
  const src = raw && typeof raw === 'object' ? raw : {};
  const kind: TraversalImpulseKind = src.kind === 'jump' || src.kind === 'land' ? src.kind : 'step';
  return {
    surface: isTraversalSurface(src.surface) ? src.surface : 'grass',
    kind,
    intensity: clampFinite(src.intensity, 0.1, 1, 0.65),
    pan: clampFinite(src.pan, -1, 1, 0),
  };
}

/**
 * Computes physical stride distance (m) for a given ground speed across Walk (`4.0 m/s`),
 * Sprint (`9.5 m/s`), and Dash (`15.0 m/s`), producing crisp natural cadences (`~2.7 -> 4.9 Hz`).
 */
export function strideLengthForSpeedMps(speedMps: number): number {
  const s = clampFinite(speedMps, 0, 60, 0);
  if (s <= TRAVERSAL_SPEED_BANDS_MPS.walk) {
    return 1.05 + 0.1 * s; // 1.45 m at 4.0 m/s (~2.76 steps/s)
  }
  if (s <= TRAVERSAL_SPEED_BANDS_MPS.sprint) {
    const t =
      (s - TRAVERSAL_SPEED_BANDS_MPS.walk) /
      (TRAVERSAL_SPEED_BANDS_MPS.sprint - TRAVERSAL_SPEED_BANDS_MPS.walk);
    return 1.45 + 0.9 * t; // 2.35 m at 9.5 m/s (~4.04 steps/s)
  }
  const t = clamp01(
    (s - TRAVERSAL_SPEED_BANDS_MPS.sprint) /
      (TRAVERSAL_SPEED_BANDS_MPS.dash - TRAVERSAL_SPEED_BANDS_MPS.sprint),
  );
  return 2.35 + 0.7 * t; // 3.05 m at 15.0 m/s (~4.92 steps/s)
}

export function createTraversalCadence(): TraversalCadenceState {
  return {
    distanceAccumM: 0,
    wasGrounded: true,
    initialized: false,
    prevVerticalSpeedMps: 0,
    nextFoot: -1,
  };
}

/**
 * Advances stride, jump push-off, and landing impact detection by one simulation step.
 * Returns a `TraversalImpulseTrigger` when a step, jump push-off, or touchdown occurs, else `null`.
 */
export function advanceTraversalCadence(
  state: TraversalCadenceState,
  input: TraversalCadenceInput,
): TraversalImpulseTrigger | null {
  const dtS = clampFinite(input.dtS, 0, 0.5, 0);
  const speed = clampFinite(input.horizontalSpeedMps, 0, 200, 0);
  const vz = clampFinite(input.verticalSpeedMps, -400, 400, 0);
  const grounded = Boolean(input.grounded);
  const surface = isTraversalSurface(input.surface) ? input.surface : 'grass';

  if (!state.initialized) {
    state.initialized = true;
    state.wasGrounded = grounded;
    state.prevVerticalSpeedMps = vz;
    state.distanceAccumM = 0;
    return null;
  }

  let trigger: TraversalImpulseTrigger | null = null;

  // 1. Grounded -> Airborne with upward push-off emits a jump impulse.
  if (state.wasGrounded && !grounded && vz >= TRAVERSAL_JUMP_UP_SPEED_MPS) {
    const intensity = clampFinite(0.3 + (vz - TRAVERSAL_JUMP_UP_SPEED_MPS) / 10, 0.3, 1, 0.55);
    trigger = { surface, kind: 'jump', intensity, pan: 0 };
    state.distanceAccumM = 0;
  }
  // 2. Airborne -> Grounded emits a velocity-scaled landing thud.
  else if (!state.wasGrounded && grounded) {
    const impactSpeed = Math.max(-state.prevVerticalSpeedMps, -vz, 0);
    if (impactSpeed >= TRAVERSAL_LAND_DOWN_SPEED_MPS) {
      const intensity = clampFinite(
        0.25 + (impactSpeed - TRAVERSAL_LAND_DOWN_SPEED_MPS) / 14,
        0.25,
        1,
        0.6,
      );
      trigger = { surface, kind: 'land', intensity, pan: 0 };
    }
    state.distanceAccumM = 0;
  }
  // 3. Grounded continuous movement emits alternating L/R footsteps scaled by stride cadence.
  else if (grounded && speed >= TRAVERSAL_MIN_WALK_SPEED_MPS && dtS > 0) {
    const strideM = strideLengthForSpeedMps(speed);
    state.distanceAccumM += speed * dtS;
    if (state.distanceAccumM >= strideM) {
      state.distanceAccumM %= strideM;
      const pan = state.nextFoot * TRAVERSAL_STRIDE_PAN;
      state.nextFoot = state.nextFoot === -1 ? 1 : -1;
      const intensity = clampFinite(
        0.28 + (speed / TRAVERSAL_SPEED_BANDS_MPS.dash) * 0.68,
        0.28,
        0.96,
        0.5,
      );
      trigger = { surface, kind: 'step', intensity, pan };
    }
  } else if (!grounded || speed < TRAVERSAL_MIN_WALK_SPEED_MPS) {
    state.distanceAccumM = 0;
  }

  state.wasGrounded = grounded;
  state.prevVerticalSpeedMps = vz;
  return trigger;
}
