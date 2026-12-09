// Pure types, sanitization, Option B strip math, and acoustic target mapping
// for the O'Neill Cylinder & Megastructure Spatial Acoustics Synthesizer (`packages/audio/src/cylinder-resonance/`).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Registered AudioWorkletProcessor name for `CylinderResonanceEngine`. */
export const CYLINDER_RESONANCE_PROCESSOR_NAME = 'arcward-cylinder-resonance';

/** Air density at or below this cutoff enforces strict airless silence (`0.0000`). */
export const CYLINDER_RESONANCE_VACUUM_DENSITY = 0.02;

/** Live world/habitat sample fed into `CylinderResonanceEngine`. */
export interface CylinderResonanceSample {
  /** Habitat topology: active on closed O'Neill cylinders (`'caps'`), exact `0` on open `'rim'`. */
  ends: 'rim' | 'caps';
  /** Cylinder radius in metres (e.g. `3_200 m` Island Three, `8_000 m` Rama). */
  radiusM: number;
  /** Rim artificial gravity in Earth g (`0..4`, nominal `1.0`). */
  gravityG: number;
  /** Option B band count (`0`/`1` = solid Option A cylinder; `>= 2` = banded, even `6` or odd `3`). */
  bands: number;
  /** Normalized circumferential coordinate `[0, 1)` around the cylinder barrel. */
  sNorm: number;
  /** Optional explicit override for Option B window-strip status (`null` derives from `bands`/`sNorm`). */
  inOptionBWindow: boolean | null;
  /** Listener altitude above cylinder floor in metres (`0..radiusM`). */
  altitudeM: number;
  /** Relative atmospheric density (`1` Earth sea level, `<= 0.02` airless silence). */
  airDensity: number;
  /** True on wrecked/depressurized hulks (silences active circulation & axial cavern hum). */
  wrecked: boolean;
  /** Master linear output trim in `[0, 2]` (`0` muted). */
  gain: number;
  /** WCAG `prefers-reduced-motion`: freezes Coriolis/shimmer LFO modulation to serene static tone. */
  reducedMotion: boolean;
  /** Collapse stereo output to identical mono channels (`outL[i] === outR[i]`). */
  monoAudio: boolean;
  /** Deterministic uint32 PRNG seed. */
  seed: number;
}

export const DEFAULT_CYLINDER_RESONANCE_SAMPLE: Readonly<CylinderResonanceSample> = {
  ends: 'rim',
  radiusM: 3_200,
  gravityG: 1,
  bands: 0,
  sNorm: 0,
  inOptionBWindow: null,
  altitudeM: 2,
  airDensity: 1,
  wrecked: false,
  gain: 1,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x3c6e_f372,
};

/** Pure resolved layer weights and fundamental pitch for `CylinderResonanceEngine`. */
export interface CylinderResonanceTargets {
  readonly active: boolean;
  /** Layer 1: warm Coriolis air-circulation & structural hull sub-bed `[0, 1]`. */
  readonly coriolisBed: number;
  /** Structural hull resonance fundamental in Hz (scales inversely with cylinder radius). */
  readonly coriolisBaseHz: number;
  /** Layer 2a: warm earth-damped acoustic body over solid Land Strips `[0, 1]`. */
  readonly landDampTone: number;
  /** Layer 2b: crystalline glass-strip shimmer over 60° Option B Window Strips `[0, 1]`. */
  readonly windowShimmer: number;
  /** Layer 3: airy cathedral-like zero-G axial-hub cavern spaciousness `[0, 1]`. */
  readonly axialCavernAir: number;
  readonly inOptionBWindow: boolean;
  readonly axialRatio: number;
  readonly masterGain: number;
}

/** Diagnostic telemetry snapshot returned by `CylinderResonanceEngine` / `CylinderResonanceProcessor`. */
export interface CylinderResonanceStats {
  readonly blocks: number;
  readonly coriolisEnv: number;
  readonly windowEnv: number;
  readonly axialEnv: number;
  readonly peakAbs: number;
}

export function emptyCylinderResonanceSample(): CylinderResonanceSample {
  return { ...DEFAULT_CYLINDER_RESONANCE_SAMPLE };
}

/**
 * Returns true when normalized circumferential coordinate `sNorm ∈ [0, 1)` falls on an O'Neill
 * Option B glass window strip (`ends === 'caps' && bands >= 2`), normalizing both even (`6`) and
 * odd (`3`) band counts identically to `packages/render/src/sky/oneill.ts`.
 */
export function isCylinderSNormInOptionBWindow(
  ends: 'rim' | 'caps',
  bands: number,
  sNorm: number,
): boolean {
  if (ends !== 'caps' || !Number.isFinite(bands) || bands < 2 || !Number.isFinite(sNorm)) {
    return false;
  }
  const wrapped = ((sNorm % 1) + 1) % 1;
  const n = Math.floor(bands);
  const stripCount = n % 2 === 0 ? n : n * 2;
  const stripIndex = Math.floor(wrapped * stripCount) % stripCount;
  return stripIndex % 2 === 1;
}

export function sanitizeCylinderResonanceSample(
  input: Readonly<Partial<CylinderResonanceSample>> | null | undefined,
  out: CylinderResonanceSample,
): CylinderResonanceSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_CYLINDER_RESONANCE_SAMPLE;
  out.ends = src.ends === 'caps' ? 'caps' : 'rim';
  out.radiusM = clampFinite(src.radiusM, 100, 100_000, DEFAULT_CYLINDER_RESONANCE_SAMPLE.radiusM);
  out.gravityG = clampFinite(src.gravityG, 0, 4, DEFAULT_CYLINDER_RESONANCE_SAMPLE.gravityG);
  out.bands =
    typeof src.bands === 'number' && Number.isFinite(src.bands)
      ? Math.max(0, Math.min(24, Math.floor(src.bands)))
      : 0;
  const rawS =
    typeof src.sNorm === 'number' && Number.isFinite(src.sNorm) ? ((src.sNorm % 1) + 1) % 1 : 0;
  out.sNorm = rawS;
  out.inOptionBWindow = typeof src.inOptionBWindow === 'boolean' ? src.inOptionBWindow : null;
  out.altitudeM = clampFinite(
    src.altitudeM,
    -500,
    100_000,
    DEFAULT_CYLINDER_RESONANCE_SAMPLE.altitudeM,
  );
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_CYLINDER_RESONANCE_SAMPLE.airDensity);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_CYLINDER_RESONANCE_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_CYLINDER_RESONANCE_SAMPLE.seed
      : DEFAULT_CYLINDER_RESONANCE_SAMPLE.seed;
  return out;
}

export function mergeCylinderResonanceSample(
  target: CylinderResonanceSample,
  patch: Readonly<Partial<CylinderResonanceSample>> | null | undefined,
): CylinderResonanceSample {
  if (patch && typeof patch === 'object') {
    if (patch.ends !== undefined) target.ends = patch.ends;
    if (patch.radiusM !== undefined) target.radiusM = patch.radiusM;
    if (patch.gravityG !== undefined) target.gravityG = patch.gravityG;
    if (patch.bands !== undefined) target.bands = patch.bands;
    if (patch.sNorm !== undefined) target.sNorm = patch.sNorm;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.wrecked !== undefined) target.wrecked = patch.wrecked;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) target.seed = patch.seed;
  }
  return sanitizeCylinderResonanceSample(target, target);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Pure, deterministic resolver mapping cylinder radius, spin gravity, Option B strip position,
 * axial altitude, and atmosphere into the 3 closed-habitat spatial acoustic layers.
 */
export function computeCylinderResonanceTargets(
  raw: Readonly<Partial<CylinderResonanceSample>> | null | undefined,
): CylinderResonanceTargets {
  const s = sanitizeCylinderResonanceSample(raw, emptyCylinderResonanceSample());
  const inOptionBWindow =
    s.inOptionBWindow !== null
      ? s.inOptionBWindow && s.ends === 'caps'
      : isCylinderSNormInOptionBWindow(s.ends, s.bands, s.sNorm);
  const axialRatio = clamp01(Math.max(0, s.altitudeM) / Math.max(100, s.radiusM));

  // Fundamental hull resonance scales inversely with cylinder radius:
  // ~85 Hz (small 800 m cylinder) -> ~54 Hz (Island Three 3,200 m) -> ~38 Hz (Rama 8,000 m).
  const radiusNorm = Math.log2(Math.max(400, Math.min(20_000, s.radiusM)) / 3_200);
  const coriolisBaseHz = Math.max(32, Math.min(96, 54 * 2 ** (-0.34 * radiusNorm)));

  if (
    s.ends !== 'caps' ||
    s.airDensity <= CYLINDER_RESONANCE_VACUUM_DENSITY ||
    s.wrecked ||
    s.gain <= 0
  ) {
    return {
      active: false,
      coriolisBed: 0,
      coriolisBaseHz,
      landDampTone: 0,
      windowShimmer: 0,
      axialCavernAir: 0,
      inOptionBWindow,
      axialRatio,
      masterGain: 0,
    };
  }

  const densityScale = Math.min(1.2, Math.sqrt(s.airDensity));
  const spinScale = 0.45 + 0.55 * clamp01(Math.sqrt(Math.max(0, s.gravityG)));

  // Layer 1: Coriolis air-circulation & structural hull sub-bed (strongest near rim, gently easing near axis).
  const coriolisBed = clamp01((0.72 - 0.28 * axialRatio) * spinScale * densityScale);

  // Surface proximity factor: Option B Land-vs-Window acoustic shift is strongest below 0.55 * R.
  const surfaceFactor = 1 - smoothstep(0.32, 0.72, axialRatio);
  const landDampTone = inOptionBWindow ? 0 : clamp01(0.68 * surfaceFactor * densityScale);
  const windowShimmer = inOptionBWindow ? clamp01(0.84 * surfaceFactor * densityScale) : 0;

  // Layer 3: Zero-G Axial-Hub Cavern Air swells gently across altitudeM / radiusM in [0.35, 0.95].
  const axialCavernAir = clamp01(smoothstep(0.35, 0.95, axialRatio) * densityScale);

  return {
    active:
      coriolisBed > 1e-4 || landDampTone > 1e-4 || windowShimmer > 1e-4 || axialCavernAir > 1e-4,
    coriolisBed,
    coriolisBaseHz,
    landDampTone,
    windowShimmer,
    axialCavernAir,
    inOptionBWindow,
    axialRatio,
    masterGain: s.gain,
  };
}
