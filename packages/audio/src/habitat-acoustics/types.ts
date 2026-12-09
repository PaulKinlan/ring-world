// Types, deterministic RingSpec-derived habitat acoustic profile, and zero-alloc sanitizers
// for the Habitat & Biome Micro-Soundscape DSP (`packages/audio/src/habitat-acoustics/`).
import type { RingEnds, RingSpec } from '@arcward/core';
import { ringSeedToAudioSeed } from '../ambience/params.ts';

export const HABITAT_ACOUSTICS_PROCESSOR_NAME = 'arcward-habitat-acoustics';

export const HABITAT_BIOME_KINDS = [
  'forest',
  'meadow',
  'alpine',
  'coast',
  'arid',
  'tundra',
  'wetland',
] as const;

export type HabitatBiomeKind = (typeof HABITAT_BIOME_KINDS)[number];

const BIOME_SET: ReadonlySet<string> = new Set(HABITAT_BIOME_KINDS);

export function isHabitatBiomeKind(raw: unknown): raw is HabitatBiomeKind {
  return typeof raw === 'string' && BIOME_SET.has(raw);
}

/** Structural subset of `RingSpec` used to derive habitat acoustic geometry & species timbre. */
export interface HabitatRingInput {
  readonly seed?: bigint | number;
  readonly ends?: RingEnds | string;
  readonly bands?: number;
  readonly radiusM?: number;
  readonly widthM?: number;
  readonly gravityG?: number;
  readonly atmosphere?: Pick<RingSpec['atmosphere'], 'density'>;
}

/** Deterministic habitat acoustic profile derived from ring geometry (O'Neill caps vs open rim). */
export interface HabitatAcousticProfile {
  readonly seed: number;
  /** True when `ends === 'caps'` (enclosed O'Neill / Rama cylinder interior). */
  readonly isEnclosedCylinder: boolean;
  /** Number of alternating land/window bands (`0` or `1` = continuous, `>= 2` = banded glass). */
  readonly bands: number;
  /** Large-volume enclosed habitat RT60 decay in seconds (`0` on open rings or vacuum). */
  readonly rt60S: number;
  /** Early-reflection shimmer wet send in `[0, 0.45]` (`0` on open rings or vacuum). */
  readonly earlyReflectionGain: number;
  /** Air-absorption lowpass damping cutoff in Hz (`[1_800, 5_500]`). */
  readonly airAbsorptionHz: number;
  /** Deterministic ring-seeded avian syrinx pitch multiplier (`[0.82, 1.24]`). */
  readonly birdPitchScale: number;
  /** Deterministic ring-seeded dusk cicada/cricket stridulation pitch in Hz (`[3_400, 4_600]`). */
  readonly chorusPitchHz: number;
}

/** Live world-state parameters driving `HabitatAcousticsEngine`. */
export interface HabitatAcousticsParams {
  /** Master output gain in `[0, 2]`. Default `0.65`. */
  gain: number;
  /** Active local biome archetype. Default `'forest'`. */
  biome: HabitatBiomeKind;
  /** Forest canopy coverage in `[0, 1]` (leaf rustle & forest songbirds). Default `0.6`. */
  forestCanopy: number;
  /** Open meadow factor in `[0, 1]` (meadow birds & soft grass air). Default `0.3`. */
  meadowOpenness: number;
  /** Coastal shoreline proximity in `[0, 1]` (pebble roll & fine surf hiss). Default `0`. */
  coastProximity: number;
  /** Height above local terrain in metres (`[0, 100_000]`; whistle engages above `600 m`). Default `2`. */
  aglM: number;
  /** Normalized daylight in `[0, 1]` (birdsong > 0.30, dusk chorus peaks 0.06..0.48). Default `0.85`. */
  daylight: number;
  /** Active storm intensity in `[0, 1]` (smoothly ducks delicate micro-ambience). Default `0`. */
  stormIntensity: number;
  /** Surface air density in atmospheres (`[0, 4]`, `<= 0.01` = vacuum silence). Default `1`. */
  airDensity: number;
  /** Atmosphere slab thickness in metres (`[0, 500_000]`). Default `12_000`. */
  airThicknessM: number;
  /** Listener altitude above ring datum in metres (`[-50_000, 1_000_000]`). Default `0`. */
  heightM: number;
  /** Softens modulation rates and stereo pan excursion (`30-accessibility.md`). Default `false`. */
  reducedMotion: boolean;
  /** Collapses stereo output to identical L/R mono (`30-accessibility.md`). Default `false`. */
  mono: boolean;
}

export interface HabitatAcousticsStats {
  readonly blocks: number;
  readonly isEnclosedCylinder: boolean;
  readonly rt60S: number;
  readonly activeChirps: number;
  readonly peakAbs: number;
}

export type HabitatAcousticsWorkletMessage =
  | { readonly type: 'params'; readonly patch: Readonly<Partial<HabitatAcousticsParams>> }
  | { readonly type: 'profile'; readonly profile: HabitatAcousticProfile }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id: number }
  | { readonly type: 'stop' };

function clamp(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v < lo ? lo : v > hi ? hi : v;
}

function hashU32(x: number): number {
  let h = (x ^ 0x9e37_79b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Derives a deterministic `HabitatAcousticProfile` from a `RingSpec` (or partial ring traits).
 * Enclosed O'Neill/Rama cylinders (`ends === 'caps'`) receive large-volume Schroeder/FDN early
 * reflections & air-absorption tails; open Ringworlds (`ends !== 'caps'`) and vacuum rings set
 * reverb parameters strictly to `0`.
 */
export function habitatProfileFromRing(
  ring: HabitatRingInput | null | undefined,
): HabitatAcousticProfile {
  const rawSeed = ring?.seed;
  const seed =
    typeof rawSeed === 'bigint'
      ? ringSeedToAudioSeed(rawSeed)
      : typeof rawSeed === 'number' && Number.isFinite(rawSeed)
        ? rawSeed >>> 0 || 0x9e37_79b9
        : 0x9e37_79b9;

  const h1 = hashU32(seed);
  const h2 = hashU32(h1 ^ 0x517c_c1b7);
  const u1 = h1 / 0xffff_ffff;
  const u2 = h2 / 0xffff_ffff;

  const isEnclosedCylinder = ring?.ends === 'caps';
  const rawBands =
    typeof ring?.bands === 'number' && Number.isFinite(ring.bands) && ring.bands >= 0
      ? Math.min(24, Math.floor(ring.bands))
      : 0;
  const atmosDensity =
    typeof ring?.atmosphere?.density === 'number' && Number.isFinite(ring.atmosphere.density)
      ? Math.max(0, ring.atmosphere.density)
      : 1;

  if (!isEnclosedCylinder || atmosDensity <= 0.01) {
    return {
      seed,
      isEnclosedCylinder,
      bands: rawBands,
      rt60S: 0,
      earlyReflectionGain: 0,
      airAbsorptionHz: 3_600,
      birdPitchScale: 0.82 + u1 * 0.42,
      chorusPitchHz: 3_400 + u2 * 1_200,
    };
  }

  // Scale enclosed cylinder RT60 smoothly with cylinder radius (1 km -> ~1.5 s, 8 km -> ~3.4 s).
  const radiusM =
    typeof ring?.radiusM === 'number' && Number.isFinite(ring.radiusM) && ring.radiusM > 0
      ? ring.radiusM
      : 3_259;
  const radiusNorm = Math.max(0, Math.min(1, (Math.log10(Math.max(500, radiusM)) - 2.7) / 1.5));
  const bandedGlassLift = rawBands >= 2 ? 0.14 : 0;
  const rt60S = Math.min(3.8, 1.4 + radiusNorm * 1.9 + bandedGlassLift);
  const earlyReflectionGain = Math.min(0.42, 0.2 + radiusNorm * 0.12 + (rawBands >= 2 ? 0.05 : 0));
  const airAbsorptionHz = Math.max(
    1_900,
    Math.min(5_200, 4_200 - radiusNorm * 1_400 + (rawBands >= 2 ? 450 : 0)),
  );

  return {
    seed,
    isEnclosedCylinder: true,
    bands: rawBands,
    rt60S,
    earlyReflectionGain,
    airAbsorptionHz,
    birdPitchScale: 0.82 + u1 * 0.42,
    chorusPitchHz: 3_400 + u2 * 1_200,
  };
}

export function sanitizeHabitatProfile(
  raw: Readonly<Partial<HabitatAcousticProfile>> | null | undefined,
  base: HabitatAcousticProfile = habitatProfileFromRing(null),
): HabitatAcousticProfile {
  if (!raw || typeof raw !== 'object') return { ...base };
  const isEnclosedCylinder =
    typeof raw.isEnclosedCylinder === 'boolean' ? raw.isEnclosedCylinder : base.isEnclosedCylinder;
  return {
    seed:
      typeof raw.seed === 'number' && Number.isFinite(raw.seed)
        ? raw.seed >>> 0 || 0x9e37_79b9
        : base.seed,
    isEnclosedCylinder,
    bands: Math.floor(clamp(raw.bands, 0, 24, base.bands)),
    rt60S: isEnclosedCylinder ? clamp(raw.rt60S, 0, 4.5, base.rt60S) : 0,
    earlyReflectionGain: isEnclosedCylinder
      ? clamp(raw.earlyReflectionGain, 0, 0.45, base.earlyReflectionGain)
      : 0,
    airAbsorptionHz: clamp(raw.airAbsorptionHz, 1_500, 6_000, base.airAbsorptionHz),
    birdPitchScale: clamp(raw.birdPitchScale, 0.7, 1.5, base.birdPitchScale),
    chorusPitchHz: clamp(raw.chorusPitchHz, 2_500, 5_500, base.chorusPitchHz),
  };
}

export function emptyHabitatAcousticsParams(): HabitatAcousticsParams {
  return {
    gain: 0.65,
    biome: 'forest',
    forestCanopy: 0.6,
    meadowOpenness: 0.3,
    coastProximity: 0,
    aglM: 2,
    daylight: 0.85,
    stormIntensity: 0,
    airDensity: 1,
    airThicknessM: 12_000,
    heightM: 0,
    reducedMotion: false,
    mono: false,
  };
}

export function sanitizeHabitatAcousticsParams(
  patch: Readonly<Partial<HabitatAcousticsParams>> | null | undefined,
  base: HabitatAcousticsParams = emptyHabitatAcousticsParams(),
): HabitatAcousticsParams {
  if (!patch || typeof patch !== 'object') return { ...base };
  return {
    gain: clamp(patch.gain, 0, 2, base.gain),
    biome: isHabitatBiomeKind(patch.biome) ? patch.biome : base.biome,
    forestCanopy: clamp(patch.forestCanopy, 0, 1, base.forestCanopy),
    meadowOpenness: clamp(patch.meadowOpenness, 0, 1, base.meadowOpenness),
    coastProximity: clamp(patch.coastProximity, 0, 1, base.coastProximity),
    aglM: clamp(patch.aglM, 0, 100_000, base.aglM),
    daylight: clamp(patch.daylight, 0, 1, base.daylight),
    stormIntensity: clamp(patch.stormIntensity, 0, 1, base.stormIntensity),
    airDensity: clamp(patch.airDensity, 0, 4, base.airDensity),
    airThicknessM: clamp(patch.airThicknessM, 0, 500_000, base.airThicknessM),
    heightM: clamp(patch.heightM, -50_000, 1_000_000, base.heightM),
    reducedMotion:
      typeof patch.reducedMotion === 'boolean' ? patch.reducedMotion : base.reducedMotion,
    mono: typeof patch.mono === 'boolean' ? patch.mono : base.mono,
  };
}
