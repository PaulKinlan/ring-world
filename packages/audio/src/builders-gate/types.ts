// Pure types, ring-seed harmonic tuning, vacuum-honesty gating & deterministic target mapper for
// `BuildersGateProcessor` (`arcward-builders-gate`, 24th registered procedural AudioWorklet, M6).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import { type RingHarmonicPalette, ringPaletteFromSeed } from '../stings/types.ts';

export const BUILDERS_GATE_PROCESSOR_NAME = 'arcward-builders-gate';
export const BUILDERS_GATE_VACUUM_DENSITY = 0.005;
export const BUILDERS_GATE_MAX_SURGES = 4;

export type BuildersGatePhase = 'on-ring' | 'rim-port' | 'launching' | 'orbital' | 'gate-transit';

export function isBuildersGatePhase(v: unknown): v is BuildersGatePhase {
  return (
    v === 'on-ring' ||
    v === 'rim-port' ||
    v === 'launching' ||
    v === 'orbital' ||
    v === 'gate-transit'
  );
}

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeBuildersGateSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x6b1d_4e29,
): number {
  if (typeof raw === 'bigint') {
    return Number(BigInt.asUintN(32, raw)) >>> 0 || fallback;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >>> 0 || fallback;
  }
  if (typeof raw === 'string' && raw.length > 0) {
    let h = 2_166_136_261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16_777_619);
    }
    return h >>> 0 || fallback;
  }
  return fallback;
}

export interface BuildersGateSample {
  /** Active M6 flight/transit phase (`on-ring` stays silent unless near a rim port or gate). */
  phase: BuildersGatePhase;
  /** True while listener is inside a pressurized spacecraft cabin or sealed rim-port gantry. */
  cabinPressurized: boolean;
  /** Ambient exterior atmospheric density (`<= 0.005` is hard vacuum). */
  airDensity: number;
  /** Normalized proximity `[0, 1]` to a Builders' Inter-Ring Jump Gate. */
  gateProximity: number;
  /** Directional stereo pan `[-1, 1]` toward the Builders' Gate or launch rail. */
  gatePan: number;
  /** Normalized rim-port electromagnetic launch rail charge `[0, 1]`. */
  railCharge: number;
  /** Normalized spacecraft orbital speed fraction `[0, 1]` shaping rail harmonic rise. */
  speedFactor: number;
  /** Normalized orbital vacuum-hush cabin stillness depth `[0, 1]`. */
  orbitalHush: number;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type BuildersGateSampleInput = Omit<Partial<BuildersGateSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_BUILDERS_GATE_SAMPLE: Readonly<BuildersGateSample> = {
  phase: 'on-ring',
  cabinPressurized: false,
  airDensity: 1,
  gateProximity: 0,
  gatePan: 0,
  railCharge: 0,
  speedFactor: 0,
  orbitalHush: 0,
  gain: 0.72,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x6b1d_4e29,
};

export interface BuildersGateTargets {
  readonly active: boolean;
  /** True when sound can physically conduct (pressurized cabin OR exterior atmosphere). */
  readonly canConduct: boolean;
  /** True in unpressurized exterior vacuum (`!cabinPressurized && airDensity <= 0.005`). */
  readonly exteriorVacuumSilent: boolean;
  readonly gateChoir: number;
  readonly orbitalCabinHush: number;
  readonly railResonance: number;
  readonly railHz: number;
  readonly gatePan: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface BuildersGateStats {
  readonly blocks: number;
  readonly activeSurges: number;
  readonly surgeCount: number;
  readonly choirEnv: number;
  readonly hushEnv: number;
  readonly railEnv: number;
  readonly peakAbs: number;
}

export function emptyBuildersGateSample(): BuildersGateSample {
  return { ...DEFAULT_BUILDERS_GATE_SAMPLE };
}

export function sanitizeBuildersGateSample(
  input: Readonly<BuildersGateSampleInput> | null | undefined,
  out: BuildersGateSample,
): BuildersGateSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_BUILDERS_GATE_SAMPLE;
  out.phase = isBuildersGatePhase(src.phase) ? src.phase : DEFAULT_BUILDERS_GATE_SAMPLE.phase;
  out.cabinPressurized = Boolean(
    src.cabinPressurized ?? DEFAULT_BUILDERS_GATE_SAMPLE.cabinPressurized,
  );
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_BUILDERS_GATE_SAMPLE.airDensity);
  out.gateProximity = clampFinite(
    src.gateProximity,
    0,
    1,
    DEFAULT_BUILDERS_GATE_SAMPLE.gateProximity,
  );
  out.gatePan = clampFinite(src.gatePan, -1, 1, DEFAULT_BUILDERS_GATE_SAMPLE.gatePan);
  out.railCharge = clampFinite(src.railCharge, 0, 1, DEFAULT_BUILDERS_GATE_SAMPLE.railCharge);
  out.speedFactor = clampFinite(src.speedFactor, 0, 1, DEFAULT_BUILDERS_GATE_SAMPLE.speedFactor);
  out.orbitalHush = clampFinite(src.orbitalHush, 0, 1, DEFAULT_BUILDERS_GATE_SAMPLE.orbitalHush);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_BUILDERS_GATE_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeBuildersGateSeed(src.seed, DEFAULT_BUILDERS_GATE_SAMPLE.seed);
  return out;
}

export function mergeBuildersGateSample(
  target: BuildersGateSample,
  patch: Readonly<BuildersGateSampleInput> | null | undefined,
): BuildersGateSample {
  if (patch && typeof patch === 'object') {
    if (patch.phase !== undefined) target.phase = patch.phase;
    if (patch.cabinPressurized !== undefined) target.cabinPressurized = patch.cabinPressurized;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.gateProximity !== undefined) target.gateProximity = patch.gateProximity;
    if (patch.gatePan !== undefined) target.gatePan = patch.gatePan;
    if (patch.railCharge !== undefined) target.railCharge = patch.railCharge;
    if (patch.speedFactor !== undefined) target.speedFactor = patch.speedFactor;
    if (patch.orbitalHush !== undefined) target.orbitalHush = patch.orbitalHush;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) {
      target.seed = normalizeBuildersGateSeed(patch.seed, target.seed);
    }
  }
  return sanitizeBuildersGateSample(target, target);
}

/** Resolves 4 ring-seeded harmonic choir frequencies (sub-root, fifth, ninth, octave) from `seed`. */
export function resolveBuildersGateChoirFreqs(
  seed: number,
): readonly [number, number, number, number] {
  const pal: RingHarmonicPalette = ringPaletteFromSeed(seed >>> 0);
  const root = pal.rootHz;
  const s0 = pal.intervals[0] ?? 0;
  const s1 = pal.intervals[4] ?? 7;
  const s2 = pal.intervals[6] ?? 14;
  return [
    root * 0.5 * 2 ** (s0 / 12),
    root * 2 ** (s1 / 12),
    root * 2 ** (s2 / 12),
    root * 2,
  ] as const;
}

/**
 * Pure deterministic mapper turning a `BuildersGateSample` into clamped `[0, 1]` targets for:
 * 1) Builders' Gate Celestial Harmonic Choir (`gateChoir`)
 * 2) Orbital Cabin Vacuum-Boundary Hush (`orbitalCabinHush`)
 * 3) Rim Launch Port Magnetic Rail Resonance (`railResonance`, `railHz`)
 *
 * Enforces strict physical vacuum honesty: unpressurized exterior EVA in vacuum
 * (`!cabinPressurized && airDensity <= 0.005`) always returns exact `0` (`active: false`).
 */
export function computeBuildersGateTargets(
  rawSample: Readonly<BuildersGateSampleInput> | null | undefined,
): BuildersGateTargets {
  const s = sanitizeBuildersGateSample(rawSample, emptyBuildersGateSample());
  const hasExteriorAir = s.airDensity > BUILDERS_GATE_VACUUM_DENSITY;
  const canConduct = s.cabinPressurized || hasExteriorAir;
  const exteriorVacuumSilent = !s.cabinPressurized && !hasExteriorAir;
  const railHz = 55 + s.speedFactor * 125;

  if (!canConduct || s.gain <= 0) {
    return {
      active: false,
      canConduct,
      exteriorVacuumSilent,
      gateChoir: 0,
      orbitalCabinHush: 0,
      railResonance: 0,
      railHz,
      gatePan: s.gatePan,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const motionScale = s.reducedMotion ? 0.68 : 1;
  const airScale = s.cabinPressurized ? 1 : clamp01(0.42 + 0.58 * Math.min(2, s.airDensity));

  // 1. Builders' Gate Celestial Harmonic Choir (swells smoothly near a gate or during gate-transit).
  const gateDrive = s.phase === 'gate-transit' ? Math.max(0.85, s.gateProximity) : s.gateProximity;
  const gateChoir = gateDrive > 0.02 ? clamp01(gateDrive * airScale * motionScale) : 0;

  // 2. Orbital Cabin Vacuum-Boundary Hush (pressurized cabin stillness contrasting exterior silence).
  const hushDrive =
    s.cabinPressurized && (s.phase === 'orbital' || s.phase === 'gate-transit')
      ? Math.max(0.35, s.orbitalHush)
      : s.cabinPressurized
        ? s.orbitalHush
        : 0;
  const orbitalCabinHush = hushDrive > 0.02 ? clamp01(hushDrive * (s.reducedMotion ? 0.8 : 1)) : 0;

  // 3. Rim Launch Port Magnetic Rail Resonance (coil hum charging at rim-port or during launch).
  const railDrive =
    s.phase === 'launching'
      ? Math.max(0.35, s.railCharge)
      : s.phase === 'rim-port'
        ? s.railCharge
        : s.railCharge * 0.5;
  const railResonance = railDrive > 0.02 ? clamp01(railDrive * airScale * motionScale) : 0;

  const active = gateChoir > 1e-4 || orbitalCabinHush > 1e-4 || railResonance > 1e-4;

  return {
    active,
    canConduct,
    exteriorVacuumSilent,
    gateChoir,
    orbitalCabinHush,
    railResonance,
    railHz,
    gatePan: s.gatePan,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
