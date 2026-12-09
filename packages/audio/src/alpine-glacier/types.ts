// Pure types, bigint-safe seed hashing, Option B strip math, biome gating & target mapper for
// `AlpineGlacierProcessor` (`arcward-alpine-glacier`, 21st registered AudioWorklet).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const ALPINE_GLACIER_PROCESSOR_NAME = 'arcward-alpine-glacier';
export const ALPINE_GLACIER_VACUUM_DENSITY = 0.02;
export const ALPINE_GLACIER_MAX_AGL_M = 1_400;
export const ALPINE_GLACIER_MAX_RIVULETS = 4;

export type AlpineGlacierBiomeMode = 'glacial-rich' | 'alpine-selective' | 'inactive';

const GLACIAL_RICH_GENERATORS = new Set(['glacial-icecap-v1', 'alpine-fjord-v1']);
const INACTIVE_GENERATORS = new Set([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'mesa-buttes-v1',
  'salt-flats-v1',
  'volcanic-caldera-v1',
]);

/**
 * Classifies alpine/glacial acoustic prominence by pluggable world generator ID:
 * - `'glacial-rich'` on `glacial-icecap-v1` & `alpine-fjord-v1` (active down to sea level)
 * - `'inactive'` (strictly `0`) on deserts, coral atolls, mesas, salt flats, and volcanic calderas
 * - `'alpine-selective'` on Ringworld / karst / cloud-forest high peaks (`>= 240 m` terrain)
 */
export function resolveAlpineGlacierBiomeMode(
  generatorId: string | null | undefined,
): AlpineGlacierBiomeMode {
  if (typeof generatorId !== 'string' || generatorId.length === 0) return 'alpine-selective';
  if (GLACIAL_RICH_GENERATORS.has(generatorId)) return 'glacial-rich';
  if (INACTIVE_GENERATORS.has(generatorId)) return 'inactive';
  return 'alpine-selective';
}

/**
 * Normalizes a `number | bigint | string` world seed into a non-zero uint32 PRNG seed.
 */
export function normalizeAlpineGlacierSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x5f37_59df,
): number {
  if (typeof raw === 'bigint') {
    const u = Number(BigInt.asUintN(32, raw)) >>> 0;
    return u || fallback;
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

/**
 * Checks whether normalized cylinder azimuth `sNorm` falls on an O'Neill Option B glass window
 * strip, normalizing both even (`bands: 6`) and odd (`bands: 3`) specs identically to `3L+3W`.
 */
export function isAlpineGlacierInOptionBWindow(
  ends: 'rim' | 'caps',
  bands: number,
  sNorm: number,
): boolean {
  if (ends !== 'caps') return false;
  if (!Number.isFinite(bands) || bands < 2) return false;
  const n = Math.floor(bands);
  const stripCount = n % 2 === 0 ? n : n * 2;
  const wrapped = Number.isFinite(sNorm) ? ((sNorm % 1) + 1) % 1 : 0;
  const stripIdx = Math.floor(wrapped * stripCount) % stripCount;
  return stripIdx % 2 === 1;
}

export interface AlpineGlacierSampleInput {
  readonly generatorId?: string;
  readonly altitudeM?: number;
  readonly groundH?: number;
  readonly windSpeedMps?: number;
  readonly iceCoverage?: number;
  readonly calvingProximity?: number;
  readonly daylight?: number;
  readonly airDensity?: number;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly sNorm?: number;
  readonly inOptionBWindow?: boolean;
  readonly submerged?: boolean;
  readonly wrecked?: boolean;
  readonly gain?: number;
  readonly reducedMotion?: boolean;
  readonly monoAudio?: boolean;
  readonly seed?: number | bigint | string;
}

export interface AlpineGlacierSample {
  generatorId: string;
  altitudeM: number;
  groundH: number;
  windSpeedMps: number;
  iceCoverage: number;
  calvingProximity: number;
  daylight: number;
  airDensity: number;
  ends: 'rim' | 'caps';
  bands: number;
  sNorm: number;
  inOptionBWindow: boolean;
  submerged: boolean;
  wrecked: boolean;
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export const DEFAULT_ALPINE_GLACIER_SAMPLE: Readonly<AlpineGlacierSample> = {
  generatorId: 'glacial-icecap-v1',
  altitudeM: 180,
  groundH: 175,
  windSpeedMps: 14,
  iceCoverage: 0.85,
  calvingProximity: 0.7,
  daylight: 0.75,
  airDensity: 1,
  ends: 'rim',
  bands: 0,
  sNorm: 0,
  inOptionBWindow: false,
  submerged: false,
  wrecked: false,
  gain: 0.78,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x5f37_59df,
};

export interface AlpineGlacierTargets {
  readonly active: boolean;
  readonly biomeMode: AlpineGlacierBiomeMode;
  readonly inOptionBWindow: boolean;
  readonly subIceCreak: number;
  readonly calvingRate: number;
  readonly spindriftHiss: number;
  readonly meltRivulet: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface AlpineGlacierStats {
  readonly blocks: number;
  readonly calvingCount: number;
  readonly activeRivulets: number;
  readonly spindriftEnv: number;
  readonly creakEnv: number;
  readonly peakAbs: number;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

export function emptyAlpineGlacierSample(): AlpineGlacierSample {
  return { ...DEFAULT_ALPINE_GLACIER_SAMPLE };
}

export function sanitizeAlpineGlacierSample(
  input: Readonly<AlpineGlacierSampleInput> | null | undefined,
  out: AlpineGlacierSample,
): AlpineGlacierSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_ALPINE_GLACIER_SAMPLE;
  out.generatorId =
    typeof src.generatorId === 'string'
      ? src.generatorId
      : DEFAULT_ALPINE_GLACIER_SAMPLE.generatorId;
  out.altitudeM = clampFinite(
    src.altitudeM,
    -5_000,
    100_000,
    DEFAULT_ALPINE_GLACIER_SAMPLE.altitudeM,
  );
  out.groundH = clampFinite(src.groundH, -5_000, 50_000, DEFAULT_ALPINE_GLACIER_SAMPLE.groundH);
  out.windSpeedMps = clampFinite(
    src.windSpeedMps,
    0,
    60,
    DEFAULT_ALPINE_GLACIER_SAMPLE.windSpeedMps,
  );
  out.iceCoverage = clampFinite(src.iceCoverage, 0, 1, DEFAULT_ALPINE_GLACIER_SAMPLE.iceCoverage);
  out.calvingProximity = clampFinite(
    src.calvingProximity,
    0,
    1,
    DEFAULT_ALPINE_GLACIER_SAMPLE.calvingProximity,
  );
  out.daylight = clampFinite(src.daylight, 0, 1, DEFAULT_ALPINE_GLACIER_SAMPLE.daylight);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_ALPINE_GLACIER_SAMPLE.airDensity);
  out.ends = src.ends === 'caps' ? 'caps' : 'rim';
  out.bands = clampFinite(src.bands, 0, 24, DEFAULT_ALPINE_GLACIER_SAMPLE.bands);
  out.sNorm = Number.isFinite(src.sNorm) ? (((src.sNorm as number) % 1) + 1) % 1 : 0;
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.submerged = Boolean(src.submerged ?? false);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_ALPINE_GLACIER_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeAlpineGlacierSeed(src.seed, DEFAULT_ALPINE_GLACIER_SAMPLE.seed);
  return out;
}

export function mergeAlpineGlacierSample(
  target: AlpineGlacierSample,
  patch: Readonly<AlpineGlacierSampleInput> | null | undefined,
): AlpineGlacierSample {
  if (patch && typeof patch === 'object') {
    if (patch.generatorId !== undefined) target.generatorId = patch.generatorId;
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.groundH !== undefined) target.groundH = patch.groundH;
    if (patch.windSpeedMps !== undefined) target.windSpeedMps = patch.windSpeedMps;
    if (patch.iceCoverage !== undefined) target.iceCoverage = patch.iceCoverage;
    if (patch.calvingProximity !== undefined) target.calvingProximity = patch.calvingProximity;
    if (patch.daylight !== undefined) target.daylight = patch.daylight;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.ends !== undefined) target.ends = patch.ends;
    if (patch.bands !== undefined) target.bands = patch.bands;
    if (patch.sNorm !== undefined) target.sNorm = patch.sNorm;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.submerged !== undefined) target.submerged = patch.submerged;
    if (patch.wrecked !== undefined) target.wrecked = patch.wrecked;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) {
      target.seed = normalizeAlpineGlacierSeed(patch.seed, target.seed);
    }
  }
  return sanitizeAlpineGlacierSample(target, target);
}

/**
 * Pure deterministic mapper turning an `AlpineGlacierSample` into clamped `[0, 1]` targets for:
 * 1) Deep sub-ice resonant creaks & groans
 * 2) Stochastic distant ice-shelf calving cracks & muffled bass rumbles
 * 3) Crystalline high-pass spindrift hiss (wind + altitude modulated)
 * 4) Subtle glacial meltwater rivulet trickle
 */
export function computeAlpineGlacierTargets(
  rawSample: Readonly<AlpineGlacierSampleInput> | null | undefined,
): AlpineGlacierTargets {
  const s = sanitizeAlpineGlacierSample(rawSample, emptyAlpineGlacierSample());
  const biomeMode = resolveAlpineGlacierBiomeMode(s.generatorId);
  const inOptionBWindow =
    s.inOptionBWindow || isAlpineGlacierInOptionBWindow(s.ends, s.bands, s.sNorm);
  const airless = s.airDensity <= ALPINE_GLACIER_VACUUM_DENSITY;
  const aglM = Math.max(0, s.altitudeM - s.groundH);
  const tooHigh = aglM >= ALPINE_GLACIER_MAX_AGL_M;
  const belowAlpineLine = biomeMode === 'alpine-selective' && s.groundH < 240 && s.altitudeM < 300;

  if (
    airless ||
    s.wrecked ||
    s.submerged ||
    inOptionBWindow ||
    biomeMode === 'inactive' ||
    tooHigh ||
    belowAlpineLine ||
    s.gain <= 0
  ) {
    return {
      active: false,
      biomeMode,
      inOptionBWindow,
      subIceCreak: 0,
      calvingRate: 0,
      spindriftHiss: 0,
      meltRivulet: 0,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const alpineWeight =
    biomeMode === 'glacial-rich'
      ? 1.0
      : smoothstep01(240, 520, Math.max(s.groundH, s.altitudeM * 0.85)) * 0.85;
  const densityScale = clamp01(0.42 + 0.58 * Math.min(2, s.airDensity));
  const surfaceFade = 1 - smoothstep01(45, 520, aglM);
  const windNorm = clamp01(s.windSpeedMps / 28);
  const altWindBoost = 0.55 + 0.45 * smoothstep01(120, 750, Math.max(0, s.altitudeM));

  const subIceCreak = clamp01(
    s.iceCoverage * alpineWeight * densityScale * surfaceFade * (s.reducedMotion ? 0.7 : 1),
  );
  const calvingRate = clamp01(
    s.calvingProximity *
      s.iceCoverage *
      alpineWeight *
      densityScale *
      (1 - smoothstep01(120, 900, aglM)) *
      (s.reducedMotion ? 0.45 : 1),
  );
  const spindriftHiss = clamp01(
    (0.18 + 0.82 * windNorm) *
      altWindBoost *
      Math.max(0.35, s.iceCoverage) *
      alpineWeight *
      densityScale *
      (1 - smoothstep01(260, ALPINE_GLACIER_MAX_AGL_M, aglM)),
  );
  // Meltwater rivulets peak at lower sunlit glacial margins (< 360 m ground, < 85 m AGL).
  const meltZone = 1 - smoothstep01(180, 480, Math.max(0, s.groundH));
  const meltRivulet = clamp01(
    (0.25 + 0.75 * s.daylight) *
      meltZone *
      s.iceCoverage *
      alpineWeight *
      densityScale *
      (1 - smoothstep01(12, 85, aglM)),
  );

  const active =
    subIceCreak > 1e-4 || calvingRate > 1e-4 || spindriftHiss > 1e-4 || meltRivulet > 1e-4;

  return {
    active,
    biomeMode,
    inOptionBWindow,
    subIceCreak,
    calvingRate,
    spindriftHiss,
    meltRivulet,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
