// Pure procedural wind-chime scale frequencies, material timbres, and parameter sanitization
// (`docs/tasks/physical-artifacts.md`, `25-audio.md`, #194).
// Rule: zero heap allocations inside any audio render quantum helper (`fillScaleFrequenciesHz`, `computeChimeTargets`).
import { clamp01, clampFinite, writeConstantPowerPan } from '../soundscape/dsp.ts';

/** Closed builder-scale vocabulary matching `@arcward/sim` artifacts. */
export const CHIME_SCALES = ['pentatonic', 'dorian', 'lydian', 'harmonic'] as const;
export type ChimeScale = (typeof CHIME_SCALES)[number];

/** Closed material timbre vocabulary matching `@arcward/sim` artifacts. */
export const CHIME_MATERIALS = ['brass', 'glass', 'stone', 'reed'] as const;
export type ChimeMaterial = (typeof CHIME_MATERIALS)[number];

/** Number of suspended resonator tubes per procedural wind chime. */
export const CHIME_TUBE_COUNT = 5;
/** Wind exposure threshold below which chimes stay silent. */
export const CHIME_MIN_WIND_STRENGTH = 0.03;

export interface ChimeParams {
  /** Scale enum index `0..3` (`pentatonic | dorian | lydian | harmonic`). */
  scaleId: number;
  /** Material enum index `0..3` (`brass | glass | stone | reed`). */
  materialId: number;
  /** Listener proximity + mute linear gain in `[0, 1]`. */
  gain: number;
  /** Stereo pan in listener camera frame `[-1, 1]`. */
  pan: number;
  /** Ambient wind exposure in `[0, 1]`. */
  windStrength: number;
  /** Short-term thermal/ridge gust factor in `[0, 1]`. */
  gustStrength: number;
  /** Deterministic non-zero uint32 identity seed for subtle chime tuning offsets. */
  seed: number;
  /** Collapses stereo panning to identical mono channels when true. */
  mono: boolean;
}

export interface ChimeMaterialProfile {
  readonly overtoneRatio: number;
  readonly overtoneMix: number;
  readonly decayS: number;
  readonly attackMix: number;
}

export interface ChimeTargets {
  scaleId: number;
  materialId: number;
  seed: number;
  gain: number;
  panL: number;
  panR: number;
  pan: number;
  windStrength: number;
  gustStrength: number;
  strikeDrive: number;
  overtoneRatio: number;
  overtoneMix: number;
  decayS: number;
  attackMix: number;
  mono: boolean;
}

export const DEFAULT_CHIME_PARAMS: Readonly<ChimeParams> = {
  scaleId: 0,
  materialId: 0,
  gain: 0,
  pan: 0,
  windStrength: 0,
  gustStrength: 0,
  seed: 1,
  mono: false,
};

const SCALE_RATIOS: readonly (readonly [number, number, number, number, number])[] = [
  // 0: pentatonic (D-suspended intervals)
  [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3],
  // 1: dorian (minor sixth-free modal flavor)
  [1, 9 / 8, 6 / 5, 4 / 3, 3 / 2],
  // 2: lydian (bright raised fourth)
  [1, 9 / 8, 5 / 4, 45 / 32, 3 / 2],
  // 3: harmonic (partials 2..6 over 220 Hz virtual root)
  [2, 3, 4, 5, 6],
];

const SCALE_BASES_HZ = [440, 392, 440, 220] as const;
const SEED_TRANSPOSITIONS = [0.9438743126816935, 1, 1.0594630943592953, 1.122462048309373] as const;
const HARMONIC_TRANSPOSITIONS = [
  0.8908987181403393, 0.9438743126816935, 1, 1.0594630943592953,
] as const;

const DEFAULT_MATERIAL_PROFILE: ChimeMaterialProfile = {
  // 0: brass — shimmering sustained metallic partial
  overtoneRatio: 2.756,
  overtoneMix: 0.28,
  decayS: 1.65,
  attackMix: 1.0,
};

const MATERIAL_PROFILES: readonly ChimeMaterialProfile[] = [
  DEFAULT_MATERIAL_PROFILE,
  // 1: glass — pure ringing crystal octave
  { overtoneRatio: 2.0, overtoneMix: 0.16, decayS: 2.2, attackMix: 0.85 },
  // 2: stone — crisp marimba/slate fourth partial, shorter sustain
  { overtoneRatio: 3.98, overtoneMix: 0.12, decayS: 0.75, attackMix: 1.1 },
  // 3: reed — warm woody hollow twelfth, quick natural damp
  { overtoneRatio: 2.98, overtoneMix: 0.34, decayS: 0.55, attackMix: 0.9 },
];

export function emptyChimeParams(): ChimeParams {
  return { ...DEFAULT_CHIME_PARAMS };
}

export function emptyChimeTargets(): ChimeTargets {
  return {
    scaleId: 0,
    materialId: 0,
    seed: 1,
    gain: 0,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    pan: 0,
    windStrength: 0,
    gustStrength: 0,
    strikeDrive: 0,
    overtoneRatio: 2.756,
    overtoneMix: 0.28,
    decayS: 1.65,
    attackMix: 1.0,
    mono: false,
  };
}

function clampEnumIndex(raw: number | undefined, count: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const i = Math.round(raw);
  if (i < 0) return 0;
  if (i >= count) return count - 1;
  return i;
}

export function sanitizeChimeSeed(seed: number | undefined): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return 1;
  const u = seed >>> 0;
  return u === 0 ? 1 : u;
}

/** Resolves scale index (`0..3`) from scale name or numeric id. */
export function resolveChimeScaleId(scale: ChimeScale | number): number {
  if (typeof scale === 'number') return clampEnumIndex(scale, CHIME_SCALES.length);
  const idx = CHIME_SCALES.indexOf(scale);
  return Math.max(idx, 0);
}

/** Resolves material index (`0..3`) from material name or numeric id. */
export function resolveChimeMaterialId(material: ChimeMaterial | number): number {
  if (typeof material === 'number') return clampEnumIndex(material, CHIME_MATERIALS.length);
  const idx = CHIME_MATERIALS.indexOf(material);
  return Math.max(idx, 0);
}

/**
 * Populates `out[0..4]` with deterministic 5-tube frequencies strictly in `[330, 1480] Hz`
 * without allocating any arrays or objects.
 */
export function fillScaleFrequenciesHz(
  scale: ChimeScale | number,
  seed: number,
  out: Float64Array,
): void {
  if (!out || out.length < CHIME_TUBE_COUNT) return;
  const id = resolveChimeScaleId(scale);
  const s = sanitizeChimeSeed(seed);
  const ratios = SCALE_RATIOS[id] ?? [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3];
  const baseHz = SCALE_BASES_HZ[id] ?? 440;
  const shift =
    id === 3 ? (HARMONIC_TRANSPOSITIONS[s & 3] ?? 1) : (SEED_TRANSPOSITIONS[s & 3] ?? 1);
  for (let i = 0; i < CHIME_TUBE_COUNT; i++) {
    const raw = baseHz * shift * (ratios[i] ?? 1);
    out[i] = raw < 330 ? 330 : Math.min(raw, 1480);
  }
}

const freqScratch = new Float64Array(CHIME_TUBE_COUNT);

/** Returns a fresh 5-tube frequency array in `[330, 1480] Hz` for `(scale, seed)`. */
export function scaleFrequenciesHz(scale: ChimeScale | number, seed = 1): readonly number[] {
  fillScaleFrequenciesHz(scale, seed, freqScratch);
  return [
    freqScratch[0] ?? 440,
    freqScratch[1] ?? 440,
    freqScratch[2] ?? 440,
    freqScratch[3] ?? 440,
    freqScratch[4] ?? 440,
  ];
}

/** Clamps every field of `input` into `out`, converting non-finite values to safe defaults. */
export function sanitizeChimeParams(
  input: Readonly<Partial<ChimeParams>>,
  out: ChimeParams,
): ChimeParams {
  const src = input && typeof input === 'object' ? input : DEFAULT_CHIME_PARAMS;
  out.scaleId = clampEnumIndex(src.scaleId, CHIME_SCALES.length);
  out.materialId = clampEnumIndex(src.materialId, CHIME_MATERIALS.length);
  out.gain = clampFinite(src.gain, 0, 1, DEFAULT_CHIME_PARAMS.gain);
  out.pan = clampFinite(src.pan, -1, 1, DEFAULT_CHIME_PARAMS.pan);
  out.windStrength = clampFinite(src.windStrength, 0, 1, DEFAULT_CHIME_PARAMS.windStrength);
  out.gustStrength = clampFinite(src.gustStrength, 0, 1, DEFAULT_CHIME_PARAMS.gustStrength);
  out.seed = sanitizeChimeSeed(src.seed);
  out.mono = Boolean(src.mono ?? DEFAULT_CHIME_PARAMS.mono);
  return out;
}

/** Applies partial `patch` into `target` in place and sanitizes all fields. */
export function mergeChimeParams(
  target: ChimeParams,
  patch: Readonly<Partial<ChimeParams>>,
): ChimeParams {
  if (patch && typeof patch === 'object') {
    if (patch.scaleId !== undefined) target.scaleId = patch.scaleId;
    if (patch.materialId !== undefined) target.materialId = patch.materialId;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.pan !== undefined) target.pan = patch.pan;
    if (patch.windStrength !== undefined) target.windStrength = patch.windStrength;
    if (patch.gustStrength !== undefined) target.gustStrength = patch.gustStrength;
    if (patch.seed !== undefined) target.seed = patch.seed;
    if (patch.mono !== undefined) target.mono = patch.mono;
  }
  return sanitizeChimeParams(target, target);
}

const panScratch = new Float32Array(2);

/** Pure zero-allocation mapping from `ChimeParams` into `ChimeTargets`. */
export function computeChimeTargets(
  params: Readonly<ChimeParams>,
  out: ChimeTargets,
): ChimeTargets {
  const src = params && typeof params === 'object' ? params : DEFAULT_CHIME_PARAMS;
  const scaleId = clampEnumIndex(src.scaleId, CHIME_SCALES.length);
  const materialId = clampEnumIndex(src.materialId, CHIME_MATERIALS.length);
  const wind = clampFinite(src.windStrength, 0, 1, 0);
  const gust = clampFinite(src.gustStrength, 0, 1, 0);
  const gain = clampFinite(src.gain, 0, 1, 0);
  const mono = Boolean(src.mono);
  const pan = mono ? 0 : clampFinite(src.pan, -1, 1, 0);
  const prof = MATERIAL_PROFILES[materialId] ?? DEFAULT_MATERIAL_PROFILE;

  writeConstantPowerPan(pan, mono, panScratch, 0);
  const activeWind = wind >= CHIME_MIN_WIND_STRENGTH ? clamp01(wind * 0.78 + gust * 0.42) : 0;

  out.scaleId = scaleId;
  out.materialId = materialId;
  out.seed = sanitizeChimeSeed(src.seed);
  out.gain = gain;
  out.pan = pan;
  out.panL = panScratch[0] ?? Math.SQRT1_2;
  out.panR = panScratch[1] ?? Math.SQRT1_2;
  out.windStrength = wind;
  out.gustStrength = gust;
  out.strikeDrive = gain > 0 ? activeWind : 0;
  out.overtoneRatio = prof.overtoneRatio;
  out.overtoneMix = prof.overtoneMix;
  out.decayS = prof.decayS;
  out.attackMix = prof.attackMix;
  out.mono = mono;
  return out;
}
