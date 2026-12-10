// Pure types, Option B strip check, bigint-safe seed hashing & deterministic target mapper for
// `ShelterHearthProcessor` (`arcward-shelter-hearth`, 23rd registered procedural AudioWorklet, M5).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const SHELTER_HEARTH_PROCESSOR_NAME = 'arcward-shelter-hearth';
export const SHELTER_HEARTH_VACUUM_DENSITY = 0.02;
export const SHELTER_HEARTH_MIN_ENCLOSURE = 0.02;
export const SHELTER_HEARTH_MAX_EMBERS = 6;

export type ShelterMaterialKind = 'timber' | 'stone' | 'composite';

/** Checks whether normalized cylinder azimuth `sNorm` falls on an O'Neill Option B glass window strip (even `6` & odd `3` normalized to `3L+3W`). */
export function isShelterHearthInOptionBWindow(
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

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeShelterHearthSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x7e4a_9c13,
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

export function isShelterMaterialKind(v: unknown): v is ShelterMaterialKind {
  return v === 'timber' || v === 'stone' || v === 'composite';
}

export interface ShelterHearthSample {
  /** Normalized shelter wall/roof enclosure `[0, 1]` (`<= 0.02` is outdoors -> silent). */
  enclosure: number;
  /** True when the modular shelter hearth fire / thermal core is active. */
  hearthLit: boolean;
  /** Thermal hearth intensity `[0, 1]`. */
  hearthWarmth: number;
  /** Exterior wind speed (m/s) muffled through shelter roof/walls (requires exterior air). */
  exteriorWindMps: number;
  /** Exterior rain/snow precipitation `[0, 1]` drumming softly on shelter roof (requires air). */
  exteriorRain: number;
  /** Dominant shelter structural material shaping acoustic creak & warmth timbre. */
  material: ShelterMaterialKind;
  /** True when a shelter/station beacon lantern is lit & humming softly. */
  beaconLit: boolean;
  /** True when the shelter interior is pressurized (enables interior hearth/beacon in vacuum while keeping exterior storm strictly 0). */
  pressurized: boolean;
  /** Ambient exterior atmospheric density (`<= 0.02` is airless vacuum). */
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

export type ShelterHearthSampleInput = Omit<Partial<ShelterHearthSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_SHELTER_HEARTH_SAMPLE: Readonly<ShelterHearthSample> = {
  enclosure: 0,
  hearthLit: false,
  hearthWarmth: 0.75,
  exteriorWindMps: 8,
  exteriorRain: 0,
  material: 'timber',
  beaconLit: false,
  pressurized: false,
  airDensity: 1,
  ends: 'rim',
  bands: 0,
  sNorm: 0,
  inOptionBWindow: false,
  submerged: false,
  wrecked: false,
  gain: 0.7,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x7e4a_9c13,
};

export interface ShelterHearthTargets {
  readonly active: boolean;
  readonly inOptionBWindow: boolean;
  readonly emberBed: number;
  readonly muffledStorm: number;
  readonly stormCutoffHz: number;
  readonly structureCreak: number;
  readonly beaconResonance: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface ShelterHearthStats {
  readonly blocks: number;
  readonly activeEmbers: number;
  readonly emberCount: number;
  readonly emberEnv: number;
  readonly stormEnv: number;
  readonly creakEnv: number;
  readonly beaconEnv: number;
  readonly peakAbs: number;
}

export function emptyShelterHearthSample(): ShelterHearthSample {
  return { ...DEFAULT_SHELTER_HEARTH_SAMPLE };
}

export function sanitizeShelterHearthSample(
  input: Readonly<ShelterHearthSampleInput> | null | undefined,
  out: ShelterHearthSample,
): ShelterHearthSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_SHELTER_HEARTH_SAMPLE;
  out.enclosure = clampFinite(src.enclosure, 0, 1, DEFAULT_SHELTER_HEARTH_SAMPLE.enclosure);
  out.hearthLit = Boolean(src.hearthLit ?? DEFAULT_SHELTER_HEARTH_SAMPLE.hearthLit);
  out.hearthWarmth = clampFinite(
    src.hearthWarmth,
    0,
    1,
    DEFAULT_SHELTER_HEARTH_SAMPLE.hearthWarmth,
  );
  out.exteriorWindMps = clampFinite(
    src.exteriorWindMps,
    0,
    60,
    DEFAULT_SHELTER_HEARTH_SAMPLE.exteriorWindMps,
  );
  out.exteriorRain = clampFinite(
    src.exteriorRain,
    0,
    1,
    DEFAULT_SHELTER_HEARTH_SAMPLE.exteriorRain,
  );
  out.material = isShelterMaterialKind(src.material)
    ? src.material
    : DEFAULT_SHELTER_HEARTH_SAMPLE.material;
  out.beaconLit = Boolean(src.beaconLit ?? DEFAULT_SHELTER_HEARTH_SAMPLE.beaconLit);
  out.pressurized = Boolean(src.pressurized ?? DEFAULT_SHELTER_HEARTH_SAMPLE.pressurized);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_SHELTER_HEARTH_SAMPLE.airDensity);
  out.ends = src.ends === 'caps' ? 'caps' : 'rim';
  out.bands = clampFinite(src.bands, 0, 24, DEFAULT_SHELTER_HEARTH_SAMPLE.bands);
  out.sNorm = Number.isFinite(src.sNorm) ? (((src.sNorm as number) % 1) + 1) % 1 : 0;
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.submerged = Boolean(src.submerged ?? false);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_SHELTER_HEARTH_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeShelterHearthSeed(src.seed, DEFAULT_SHELTER_HEARTH_SAMPLE.seed);
  return out;
}

export function mergeShelterHearthSample(
  target: ShelterHearthSample,
  patch: Readonly<ShelterHearthSampleInput> | null | undefined,
): ShelterHearthSample {
  if (patch && typeof patch === 'object') {
    if (patch.enclosure !== undefined) target.enclosure = patch.enclosure;
    if (patch.hearthLit !== undefined) target.hearthLit = patch.hearthLit;
    if (patch.hearthWarmth !== undefined) target.hearthWarmth = patch.hearthWarmth;
    if (patch.exteriorWindMps !== undefined) target.exteriorWindMps = patch.exteriorWindMps;
    if (patch.exteriorRain !== undefined) target.exteriorRain = patch.exteriorRain;
    if (patch.material !== undefined) target.material = patch.material;
    if (patch.beaconLit !== undefined) target.beaconLit = patch.beaconLit;
    if (patch.pressurized !== undefined) target.pressurized = patch.pressurized;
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
      target.seed = normalizeShelterHearthSeed(patch.seed, target.seed);
    }
  }
  return sanitizeShelterHearthSample(target, target);
}

/**
 * Pure deterministic target mapper turning a `ShelterHearthSample` into clamped `[0, 1]` targets
 * for crackling timber hearth embers, muffled exterior storm occlusion, structural timber/composite
 * settling creaks, and warm shelter beacon lantern resonance.
 */
export function computeShelterHearthTargets(
  rawSample: Readonly<ShelterHearthSampleInput> | null | undefined,
): ShelterHearthTargets {
  const s = sanitizeShelterHearthSample(rawSample, emptyShelterHearthSample());
  const inOptionBWindow =
    s.inOptionBWindow || isShelterHearthInOptionBWindow(s.ends, s.bands, s.sNorm);
  const hasExteriorAir = s.airDensity > SHELTER_HEARTH_VACUUM_DENSITY;
  const hasInteriorAir = hasExteriorAir || s.pressurized;
  const stormCutoffHz = 620 - 460 * s.enclosure;

  if (
    !hasInteriorAir ||
    s.wrecked ||
    s.submerged ||
    inOptionBWindow ||
    s.enclosure <= SHELTER_HEARTH_MIN_ENCLOSURE ||
    s.gain <= 0
  ) {
    return {
      active: false,
      inOptionBWindow,
      emberBed: 0,
      muffledStorm: 0,
      stormCutoffHz,
      structureCreak: 0,
      beaconResonance: 0,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const interiorDensity = hasExteriorAir ? clamp01(0.45 + 0.55 * Math.min(2, s.airDensity)) : 0.82;
  const motionScale = s.reducedMotion ? 0.68 : 1;
  const enc = s.enclosure;
  const windNorm = clamp01(s.exteriorWindMps / 26);

  // 1. Crackling hearth bed & warm glowing embers (requires lit hearth + interior air).
  const emberBed = s.hearthLit
    ? clamp01(enc * (0.28 + 0.72 * s.hearthWarmth) * interiorDensity * motionScale)
    : 0;

  // 2. Muffled exterior storm/wind/rain drumming on shelter roof (strictly 0 in vacuum).
  const stormDrive = Math.max(windNorm * 0.85, s.exteriorRain);
  const muffledStorm =
    hasExteriorAir && stormDrive > 0.02
      ? clamp01(enc * stormDrive * interiorDensity * (s.reducedMotion ? 0.78 : 1))
      : 0;

  // 3. Structural timber/composite settling creaks driven by exterior wind load or hearth warmth.
  const materialScale = s.material === 'timber' ? 1.0 : s.material === 'composite' ? 0.65 : 0.28;
  const loadDrive = hasExteriorAir
    ? Math.max(windNorm * 0.8, s.hearthLit ? s.hearthWarmth * 0.45 : 0)
    : s.hearthLit
      ? s.hearthWarmth * 0.4
      : 0;
  const structureCreak = clamp01(enc * materialScale * loadDrive * interiorDensity * motionScale);

  // 4. Warm harmonic fifth beacon lantern resonance inside repaired/lit shelter.
  const beaconResonance = s.beaconLit
    ? clamp01(enc * 0.68 * interiorDensity * (s.reducedMotion ? 0.8 : 1))
    : 0;

  const active =
    emberBed > 1e-4 || muffledStorm > 1e-4 || structureCreak > 1e-4 || beaconResonance > 1e-4;

  return {
    active,
    inOptionBWindow,
    emberBed,
    muffledStorm,
    stormCutoffHz,
    structureCreak,
    beaconResonance,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
