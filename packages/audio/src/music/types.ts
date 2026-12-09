// Types, RingSpec-derived musical DNA, earned-moment bloom kinds, and WCAG captions
// for the Generative Ring-Seeded Ambient Music Layer (`docs/design/25-audio.md`, Choice A1(b)).
import type { RingClass, StarClass } from '@arcward/core';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { clampFinite } from '../soundscape/dsp.ts';

export const MUSIC_PROCESSOR_NAME = 'arcward-music';

export type MusicWorkletMessage =
  | { readonly type: 'params'; readonly patch: Readonly<Partial<AmbientMusicParams>> }
  | { readonly type: 'profile'; readonly profile: RingMusicProfile }
  | { readonly type: 'bloom'; readonly kind: MusicBloomKind; readonly opts?: MusicBloomOptions }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id: number }
  | { readonly type: 'stop' };

export const MUSIC_BLOOM_KINDS = ['dawn', 'overlook', 'arch-rise', 'eclipse', 'horizon'] as const;

export type MusicBloomKind = (typeof MUSIC_BLOOM_KINDS)[number];

export const MUSIC_MODES = ['lydian', 'dorian', 'pentatonic', 'open-fifth'] as const;
export type MusicModeName = (typeof MUSIC_MODES)[number];

/** Structural subset of `RingSpec` (or explicit ring traits) used to seed a ring's musical DNA. */
export interface RingMusicSeedInput {
  readonly seed?: bigint | number;
  readonly starClass?: StarClass | string;
  readonly ringClass?: RingClass | string;
  /** Ring radius in metres (`~1e6` bishop .. `~1.5e11` great ring). */
  readonly radiusM?: number;
  /** Optional explicit normalized ring age/patina in `[0, 1]`; derived deterministically from `seed` when omitted. */
  readonly age?: number;
}

/** Deterministic musical DNA derived from a ring's seed, star class, scale, and age. */
export interface RingMusicProfile {
  /** Deterministic uint32 seed derived from `RingSpec.seed`. */
  readonly seed: number;
  readonly starClass: StarClass;
  readonly modeName: MusicModeName;
  /** Root tonic frequency in Hz (`[110, 220]`). */
  readonly rootHz: number;
  /** Semitone scale intervals for harmonic pads & sparse motifs. */
  readonly intervals: readonly number[];
  /** Four deterministic scale-degree indices forming the ring's signature motif. */
  readonly motifDegrees: readonly [number, number, number, number];
  /** Warm lowpass base cutoff in Hz (`[850, 1950]`). */
  readonly brightnessHz: number;
  /** Pad shimmer detune depth in `[0.08, 0.48]`. */
  readonly shimmerDepth: number;
  /** Subtle warm analog pitch drift in cents (`[0.5, 6]`), scaling with ring age. */
  readonly driftCents: number;
  /** Slow breath LFO rate in Hz (`[0.05, 0.14]`). */
  readonly breathRateHz: number;
  /** Pad dissolve tail in seconds (`[4.5, 9.5]`), scaling with ring radius. */
  readonly dissolveTailS: number;
  /** Sparse inter-note spacing in seconds (`[0.55, 1.35]`). */
  readonly motifStepS: number;
  /** Normalized ring age in `[0, 1]`. */
  readonly age: number;
}

/** Live world-state modulation parameters for the ambient music voice. */
export interface AmbientMusicParams {
  /** Master music gain in `[0, 2]`. Default `0.55`. */
  gain: number;
  /** Normalized daylight in `[0, 1]` (`0` deep night, `1` full noon). Default `0.85`. */
  daylight: number;
  /** Normalized shadow-square eclipse intensity in `[0, 1]`. Default `0`. */
  eclipse: number;
  /** Normalized ambient wind intensity in `[0, 1]` — gently dissolves music back into wind. Default `0.2`. */
  windIntensity: number;
  /** Normalized cave/shelter enclosure in `[0, 1]` — warms treble indoors/underground. Default `0`. */
  enclosure: number;
  /** External sidechain ducking in `[0, 1]` (e.g. Echo-Stone playback or storm peak). Default `0`. */
  duck: number;
  /** Collapse stereo spread to identical L/R mono output (`30-accessibility.md`). Default `false`. */
  mono: boolean;
}

export interface MusicBloomOptions {
  /** Normalized bloom intensity in `[0, 1]`. Default `0.78`. */
  readonly intensity?: number;
  /** Stereo pan bias in `[-1, 1]`. Default `0`. */
  readonly pan?: number;
  /** Override ring profile for this bloom. */
  readonly profile?: RingMusicProfile;
}

export interface MusicCaptionEvent {
  readonly kind: MusicBloomKind;
  readonly category: 'music';
  readonly label: string;
}

const MODE_INTERVALS: Readonly<Record<MusicModeName, readonly number[]>> = {
  lydian: [0, 2, 4, 6, 7, 11, 14, 19],
  dorian: [0, 2, 3, 7, 9, 12, 14, 19],
  pentatonic: [0, 2, 5, 7, 9, 12, 14, 19],
  'open-fifth': [0, 7, 12, 14, 19, 24, 26, 31],
};

interface StarCharacter {
  readonly mode: MusicModeName;
  readonly baseRootHz: number;
  readonly brightnessHz: number;
  readonly shimmerDepth: number;
  readonly breathRateHz: number;
}

const STAR_CHARACTERS: Readonly<Record<StarClass, StarCharacter>> = {
  red: {
    mode: 'dorian',
    baseRootHz: 110.0, // A2
    brightnessHz: 920,
    shimmerDepth: 0.16,
    breathRateHz: 0.06,
  },
  orange: {
    mode: 'pentatonic',
    baseRootHz: 130.81, // C3
    brightnessHz: 1180,
    shimmerDepth: 0.22,
    breathRateHz: 0.075,
  },
  yellow: {
    mode: 'lydian',
    baseRootHz: 146.83, // D3
    brightnessHz: 1520,
    shimmerDepth: 0.26,
    breathRateHz: 0.09,
  },
  white: {
    mode: 'open-fifth',
    baseRootHz: 164.81, // E3
    brightnessHz: 1880,
    shimmerDepth: 0.32,
    breathRateHz: 0.105,
  },
  binary: {
    mode: 'lydian',
    baseRootHz: 138.59, // C#3
    brightnessHz: 1640,
    shimmerDepth: 0.44,
    breathRateHz: 0.12,
  },
};

const VALID_STAR_CLASSES = new Set<StarClass>(['red', 'orange', 'yellow', 'white', 'binary']);

function splitMix32(x: number): number {
  let h = (x ^ 0x9e37_79b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function isMusicBloomKind(v: unknown): v is MusicBloomKind {
  return typeof v === 'string' && (MUSIC_BLOOM_KINDS as readonly string[]).includes(v);
}

export function emptyAmbientMusicParams(): AmbientMusicParams {
  return {
    gain: 0.55,
    daylight: 0.85,
    eclipse: 0,
    windIntensity: 0.2,
    enclosure: 0,
    duck: 0,
    mono: false,
  };
}

export function sanitizeAmbientMusicParams(
  patch: Readonly<Partial<AmbientMusicParams>> | null | undefined,
  out: AmbientMusicParams = emptyAmbientMusicParams(),
): AmbientMusicParams {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  out.gain = clampFinite(patch.gain, 0, 2, out.gain);
  out.daylight = clampFinite(patch.daylight, 0, 1, out.daylight);
  out.eclipse = clampFinite(patch.eclipse, 0, 1, out.eclipse);
  out.windIntensity = clampFinite(patch.windIntensity, 0, 1, out.windIntensity);
  out.enclosure = clampFinite(patch.enclosure, 0, 1, out.enclosure);
  out.duck = clampFinite(patch.duck, 0, 1, out.duck);
  if (typeof patch.mono === 'boolean') out.mono = patch.mono;
  return out;
}

/**
 * Derives a deterministic `RingMusicProfile` from a `RingSpec` (or partial seed input).
 * Distinct star classes, ring scales, and seeds yield distinct harmonic modes, registers,
 * decay tails, and 4-note signature motifs.
 */
export function musicProfileFromRing(input?: RingMusicSeedInput | null): RingMusicProfile {
  const safe = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const seed = ringSeedToAudioSeed(safe.seed ?? 0x9e37_79b9);
  const h1 = splitMix32(seed);
  const h2 = splitMix32((h1 ^ 0x517c_c1b7) >>> 0);

  const rawStar = safe.starClass;
  const starClass: StarClass =
    typeof rawStar === 'string' && VALID_STAR_CLASSES.has(rawStar as StarClass)
      ? (rawStar as StarClass)
      : (['red', 'orange', 'yellow', 'white', 'binary'][h1 % 5] as StarClass);

  const character = STAR_CHARACTERS[starClass] ?? STAR_CHARACTERS.yellow;
  const intervals = MODE_INTERVALS[character.mode];

  // Log-scale radius across Bishop (~1e6 m) to Great Ring (~1.5e11 m) into [0, 1].
  const rawRadius =
    typeof safe.radiusM === 'number' && Number.isFinite(safe.radiusM) && safe.radiusM > 0
      ? safe.radiusM
      : safe.ringClass === 'great'
        ? 1.5e11
        : safe.ringClass === 'orbital'
          ? 3e9
          : safe.ringClass === 'bishop'
            ? 1e6
            : 6.4e6;
  const logNorm = clampFinite((Math.log10(Math.max(1e5, rawRadius)) - 6) / 5.2, 0, 1, 0.25);

  // Larger rings sit slightly deeper in register and bloom/dissolve across longer tails.
  const seedSemis = (h1 >>> 8) % 5; // 0..4 semitone deterministic offset
  const scaleShiftSemis = -2.5 * logNorm;
  const rootHz = clampFinite(
    character.baseRootHz * 2 ** ((seedSemis + scaleShiftSemis) / 12),
    105,
    240,
    146.83,
  );

  const age =
    typeof safe.age === 'number' && Number.isFinite(safe.age)
      ? clampFinite(safe.age, 0, 1, 0.5)
      : (h2 & 0xffff) / 0xffff;

  const dissolveTailS = clampFinite(4.5 + logNorm * 5.0, 4.5, 9.5, 6.0);
  const driftCents = clampFinite(0.6 + age * 5.2, 0.5, 6.0, 2.5);
  const motifStepS = clampFinite(0.58 + age * 0.45 + logNorm * 0.28, 0.55, 1.35, 0.85);
  const brightnessHz = clampFinite(
    character.brightnessHz * (1.06 - age * 0.18),
    850,
    1950,
    character.brightnessHz,
  );

  // Build a contemplative 4-note signature motif rooted on degree 0.
  const n = intervals.length;
  const d1 = 2 + ((h2 >>> 16) % Math.max(1, n - 3));
  const d2 = 4 + ((h2 >>> 20) % Math.max(1, n - 4));
  const d3 = 1 + ((h2 >>> 24) % Math.max(1, n - 2));

  return {
    seed,
    starClass,
    modeName: character.mode,
    rootHz,
    intervals,
    motifDegrees: [0, d1, d2, d3],
    brightnessHz,
    shimmerDepth: character.shimmerDepth,
    driftCents,
    breathRateHz: character.breathRateHz,
    dissolveTailS,
    motifStepS,
    age,
  };
}

/** Validates and clamps a possibly untrusted `RingMusicProfile` object before DSP use. */
export function sanitizeMusicProfile(
  raw: Partial<RingMusicProfile> | null | undefined,
): RingMusicProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return musicProfileFromRing();
  }
  const base = musicProfileFromRing({
    seed: raw.seed,
    starClass: raw.starClass,
    age: raw.age,
  });
  const modeName: MusicModeName =
    typeof raw.modeName === 'string' && (MUSIC_MODES as readonly string[]).includes(raw.modeName)
      ? (raw.modeName as MusicModeName)
      : base.modeName;
  const intervals = MODE_INTERVALS[modeName];
  const rawMotif = Array.isArray(raw.motifDegrees) ? raw.motifDegrees : null;
  const clampDeg = (v: unknown, fb: number): number =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(0, Math.min(intervals.length - 1, Math.trunc(v)))
      : fb;
  const motifDegrees: readonly [number, number, number, number] = rawMotif
    ? [
        clampDeg(rawMotif[0], base.motifDegrees[0]),
        clampDeg(rawMotif[1], base.motifDegrees[1]),
        clampDeg(rawMotif[2], base.motifDegrees[2]),
        clampDeg(rawMotif[3], base.motifDegrees[3]),
      ]
    : base.motifDegrees;

  return {
    seed: base.seed,
    starClass: base.starClass,
    modeName,
    rootHz: clampFinite(raw.rootHz, 105, 240, base.rootHz),
    intervals,
    motifDegrees,
    brightnessHz: clampFinite(raw.brightnessHz, 850, 1950, base.brightnessHz),
    shimmerDepth: clampFinite(raw.shimmerDepth, 0.05, 0.5, base.shimmerDepth),
    driftCents: clampFinite(raw.driftCents, 0, 8, base.driftCents),
    breathRateHz: clampFinite(raw.breathRateHz, 0.03, 0.25, base.breathRateHz),
    dissolveTailS: clampFinite(raw.dissolveTailS, 2.0, 12.0, base.dissolveTailS),
    motifStepS: clampFinite(raw.motifStepS, 0.3, 2.0, base.motifStepS),
    age: base.age,
  };
}

export function formatMusicCaption(kind: MusicBloomKind): MusicCaptionEvent {
  switch (kind) {
    case 'dawn':
      return { kind, category: 'music', label: 'Dawn ambient harmony rising' };
    case 'overlook':
      return { kind, category: 'music', label: 'Overlook discovery motif' };
    case 'arch-rise':
      return { kind, category: 'music', label: 'Arch horizon chord swelling' };
    case 'eclipse':
      return { kind, category: 'music', label: 'Eclipse hushed resonance' };
    case 'horizon':
      return { kind, category: 'music', label: 'Distant horizon motif' };
  }
}
