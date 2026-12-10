// Pure types, sanitization, and stride/landing cadence tracker for procedural material-aware
// footsteps and ground-impact synthesis (`docs/design/25-audio.md` #2, `#1172`).
import { DEFAULT_AIR_THICKNESS_M } from '../ambience/params.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Supported surface material acoustic profiles (`docs/design/25-audio.md`). */
export const FOOTSTEP_MATERIALS = [
  'grass',
  'sand',
  'rock',
  'snow',
  'water',
  'foundation',
  'metal',
] as const;

export type FootstepMaterial = (typeof FOOTSTEP_MATERIALS)[number];

/** Footstep impulse kind: regular walking/sprinting step vs air-to-ground landing impact. */
export type FootstepKind = 'step' | 'land';

/** Continuous environment and accessibility parameters for `FootstepVoice`. */
export interface FootstepParams {
  /** Relative air density in `[0, 4]` (`1` Earth sea level, `0` vacuum silence). */
  airDensity: number;
  /** Atmospheric slab thickness in metres (`0` vacuum). */
  airThicknessM: number;
  /** Listener height above datum in metres (for thin-air scaling). */
  heightM: number;
  /** Independent player-footstep linear gain trim in `[0, 2]` (`30-accessibility.md`). */
  gain: number;
  /** Collapse stereo stride panning to identical mono channels (`30-accessibility.md`). */
  mono: boolean;
}

export const DEFAULT_FOOTSTEP_PARAMS: Readonly<FootstepParams> = {
  airDensity: 1,
  airThicknessM: DEFAULT_AIR_THICKNESS_M,
  heightM: 0,
  gain: 1,
  mono: false,
};

/** One-shot footstep or landing trigger event. */
export interface FootstepTrigger {
  readonly material: FootstepMaterial;
  readonly kind: FootstepKind;
  /** Impact intensity in `[0.1, 1]`. */
  readonly intensity: number;
  /** Stereo pan in `[-1, 1]` (alternating `±0.14` for strides, `0` for landings). */
  readonly pan: number;
}

/** Mutable stride-distance and touchdown detector state (reused across frames). */
export interface FootstepCadenceState {
  distanceAccumM: number;
  wasGrounded: boolean;
  lastHeightM: number;
  hasLastHeight: boolean;
  nextFoot: -1 | 1;
}

/** Input sample for `advanceFootstepCadence`. */
export interface FootstepCadenceInput {
  readonly dtS: number;
  readonly horizontalSpeedMps: number;
  readonly heightM: number;
  readonly grounded: boolean;
  readonly material: FootstepMaterial;
}

export const FOOTSTEP_STRIDE_PAN = 0.14;
export const FOOTSTEP_MIN_SPEED_MPS = 0.45;
export const FOOTSTEP_LAND_SPEED_MPS = 2.2;

export function emptyFootstepParams(): FootstepParams {
  return { ...DEFAULT_FOOTSTEP_PARAMS };
}

export function isFootstepMaterial(value: unknown): value is FootstepMaterial {
  return typeof value === 'string' && (FOOTSTEP_MATERIALS as readonly string[]).includes(value);
}

export function resolveFootstepMaterialId(material: unknown): number {
  if (typeof material === 'string') {
    const idx = (FOOTSTEP_MATERIALS as readonly string[]).indexOf(material);
    if (idx >= 0) return idx;
  }
  return 0;
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function sanitizeFootstepParams(
  input: Readonly<Partial<FootstepParams>> | null | undefined,
  out: FootstepParams,
): FootstepParams {
  const src =
    input && typeof input === 'object' && !Array.isArray(input) ? input : DEFAULT_FOOTSTEP_PARAMS;
  out.airDensity = clampFinite(
    ownProp(src, 'airDensity'),
    0,
    4,
    DEFAULT_FOOTSTEP_PARAMS.airDensity,
  );
  out.airThicknessM = clampFinite(
    ownProp(src, 'airThicknessM'),
    0,
    1e7,
    DEFAULT_FOOTSTEP_PARAMS.airThicknessM,
  );
  out.heightM = clampFinite(ownProp(src, 'heightM'), -1e6, 1e7, DEFAULT_FOOTSTEP_PARAMS.heightM);
  out.gain = clampFinite(ownProp(src, 'gain'), 0, 2, DEFAULT_FOOTSTEP_PARAMS.gain);
  out.mono = Boolean(ownProp(src, 'mono') ?? DEFAULT_FOOTSTEP_PARAMS.mono);
  return out;
}

export function mergeFootstepParams(
  target: FootstepParams,
  patch: Readonly<Partial<FootstepParams>> | null | undefined,
): FootstepParams {
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    const airDensity = ownProp(patch, 'airDensity');
    if (airDensity !== undefined) target.airDensity = airDensity;
    const airThicknessM = ownProp(patch, 'airThicknessM');
    if (airThicknessM !== undefined) target.airThicknessM = airThicknessM;
    const heightM = ownProp(patch, 'heightM');
    if (heightM !== undefined) target.heightM = heightM;
    const gain = ownProp(patch, 'gain');
    if (gain !== undefined) target.gain = gain;
    const mono = ownProp(patch, 'mono');
    if (mono !== undefined) target.mono = mono;
  }
  return sanitizeFootstepParams(target, target);
}

export function createFootstepCadence(): FootstepCadenceState {
  return {
    distanceAccumM: 0,
    wasGrounded: true,
    lastHeightM: 0,
    hasLastHeight: false,
    nextFoot: -1,
  };
}

/**
 * Advances stride accumulation and touchdown detection. Returns a `FootstepTrigger` when a
 * footfall or landing impact occurs, or `null` otherwise. Pure and deterministic.
 */
export function advanceFootstepCadence(
  state: FootstepCadenceState,
  input: FootstepCadenceInput,
): FootstepTrigger | null {
  if (
    !state ||
    typeof state !== 'object' ||
    Array.isArray(state) ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  ) {
    return null;
  }
  const dtS = Number.isFinite(input.dtS) && input.dtS > 0 ? Math.min(input.dtS, 0.5) : 0;
  const speed = Number.isFinite(input.horizontalSpeedMps)
    ? Math.min(1e6, Math.max(0, input.horizontalSpeedMps))
    : 0;
  const hasFiniteHeight = Number.isFinite(input.heightM);
  const h = hasFiniteHeight ? input.heightM : state.lastHeightM;
  const material: FootstepMaterial = isFootstepMaterial(input.material) ? input.material : 'grass';

  if (!Number.isFinite(state.distanceAccumM) || state.distanceAccumM < 0) {
    state.distanceAccumM = 0;
  }

  let trigger: FootstepTrigger | null = null;
  const fallSpeedMps =
    state.hasLastHeight && hasFiniteHeight && dtS > 0.001
      ? Math.max(0, (state.lastHeightM - h) / dtS)
      : 0;

  if (input.grounded) {
    if (!state.wasGrounded && fallSpeedMps >= FOOTSTEP_LAND_SPEED_MPS) {
      const intensity = clamp01(0.28 + (fallSpeedMps - FOOTSTEP_LAND_SPEED_MPS) / 14);
      state.distanceAccumM = 0;
      trigger = {
        material,
        kind: 'land',
        intensity: Math.max(0.25, intensity),
        pan: 0,
      };
    } else if (speed >= FOOTSTEP_MIN_SPEED_MPS && dtS > 0) {
      // Stride length stretches smoothly from 1.45 m walking to 2.25 m sprinting.
      const sprintT = clamp01((speed - 3.5) / 8.5);
      const strideM = 1.45 + 0.8 * sprintT;
      const nextAccum = state.distanceAccumM + speed * dtS;
      state.distanceAccumM = Number.isFinite(nextAccum) ? nextAccum : strideM;
      if (state.distanceAccumM >= strideM) {
        const rem = state.distanceAccumM % strideM;
        state.distanceAccumM = Number.isFinite(rem) ? rem : 0;
        const foot = state.nextFoot === 1 ? 1 : -1;
        state.nextFoot = foot === -1 ? 1 : -1;
        const intensity = clamp01(0.24 + 0.66 * clamp01(speed / 10));
        trigger = {
          material,
          kind: 'step',
          intensity: Math.max(0.18, intensity),
          pan: foot * FOOTSTEP_STRIDE_PAN,
        };
      }
    } else {
      state.distanceAccumM = 0;
    }
  } else {
    state.distanceAccumM = 0;
  }

  state.wasGrounded = input.grounded;
  if (hasFiniteHeight) {
    state.lastHeightM = h;
    state.hasLastHeight = true;
  }
  return trigger;
}
