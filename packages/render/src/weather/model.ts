import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import type {
  PrecipKind,
  WeatherDebugOverride,
  WeatherRenderSample,
  WeatherVisualState,
} from './types.ts';

const EARTH_SCALE_HEIGHT_M = 8500;
const THIN_AIR_FACTOR = 5;
const TWO_PI = 2 * Math.PI;

/** Altitude (metres) where open-ring precipitation begins fading beneath the cloud deck (#5223). */
export const CLOUD_PRECIP_FADE_START_M = 1_800;
/** Altitude (metres) above the cloud deck where open-ring precipitation reaches 0 (#5223). */
export const CLOUD_PRECIP_CEILING_M = 2_500;

/** Atmospheric density at or below which precipitation, haze & lightning are strictly 0-draw vacuum. */
export const WEATHER_VACUUM_DENSITY_CUTOFF = 0.05;

/** Minimum 3.5 s cadence between convective flash slots (<= 0.29 Hz, << WCAG 3 Hz limit). */
export const LIGHTNING_SLOT_S = 3.5;
const LIGHTNING_DECAY_S = 0.14;
/** Bounded peak HDR flash scale ensuring full-frame delta L < 0.08 (< 0.10 WCAG threshold). */
export const LIGHTNING_MAX_INTENSITY = 0.18;

const lightScratch = createLightSample();

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ 0xc2b2ae3d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  return h / 4294967296;
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function mulModFinite(a: number, b: number, mod: number): number {
  const aMod = floorMod(a, mod);
  const bMod = floorMod(b, mod);
  const direct = aMod * bMod;
  if (Number.isFinite(direct)) {
    return normalizeZero(floorMod(direct, mod));
  }
  const bInt = Math.trunc(bMod);
  let res = normalizeZero(floorMod(aMod * (bMod - bInt), mod));
  let cur = aMod;
  let rem = bInt;
  while (rem > 0) {
    if (rem % 2 === 1) {
      res = floorMod(res + cur, mod);
    }
    rem = Math.floor(rem / 2);
    if (rem > 0) {
      cur = floorMod(cur + cur, mod);
    }
  }
  return normalizeZero(res);
}

/**
 * Overflow-safe circumferential wrap `(ts0 * TILE_BASE_M + s) mod circumferenceM`
 * without forming `ts0 * TILE_BASE_M` directly (stays exact even near `Number.MAX_VALUE`).
 */
export function wrapWeatherAbsS(ts0: number, s: number, circumferenceM: number): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    const raw = safeTs0 * TILE_BASE_M + safeS;
    return Number.isFinite(raw) ? normalizeZero(raw) : 0;
  }
  const tsMod = mulModFinite(safeTs0, TILE_BASE_M, circumferenceM);
  const sMod = floorMod(safeS, circumferenceM);
  return normalizeZero(floorMod(tsMod + sMod, circumferenceM));
}

/** Deterministic unit scalar `[0, 1)` from a 64-bit ring seed. */
export function weatherSeedUnit(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo, hi);
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    const lo = Math.trunc(seed) >>> 0;
    const hi = Math.floor(Math.abs(seed) / 4294967296) >>> 0;
    return hashU32(lo, hi);
  }
  return hashU32(0x12345678, 0x9abcdef0);
}

export function precipKindToCode(kind: PrecipKind): 0 | 1 | 2 | 3 {
  if (kind === 'rain') return 1;
  if (kind === 'snow') return 2;
  if (kind === 'dust') return 3;
  return 0;
}

/** Allocates a reusable `WeatherVisualState` struct. */
export function createWeatherVisualState(): WeatherVisualState {
  return {
    precipKind: 'none',
    precipKindCode: 0,
    precipRate: 0,
    windS_mps: 0,
    windU_mps: 0,
    wetSurface: 0,
    lightningFlash: 0,
    airDensity: 1,
    stormIntensity: 0,
    hazeStrength: 0,
    camRightS: 0,
    camRightU: 1,
    camFwdS: 1,
    camFwdU: 0,
    camPitchRad: 0,
    coupledStrength: 0,
    stormAzRad: null,
  };
}

/**
 * Evaluates a WCAG 2.2 SC 2.3.1 compliant distant lightning sky pulse (`[0, LIGHTNING_MAX_INTENSITY]`).
 * At most one single-peaked flash occurs inside any `3.5 s` bucket (`<= 0.29 Hz << 3 Hz`) with
 * smooth onset and bounded peak amplitude so sliding-window general/red flash counts remain safe.
 */
export function evaluateLightningPulse(
  seedUnit: number,
  timeS: number,
  stormCellDistM: number,
  precipRate: number,
  airDensity: number,
): number {
  if (
    !Number.isFinite(timeS) ||
    !Number.isFinite(stormCellDistM) ||
    !Number.isFinite(precipRate) ||
    !Number.isFinite(airDensity)
  ) {
    return 0;
  }
  if (airDensity <= WEATHER_VACUUM_DENSITY_CUTOFF || precipRate < 0.25 || stormCellDistM > 32_000) {
    return 0;
  }

  const wrappedT = floorMod(timeS, 86_400);
  const bucket = Math.floor(wrappedT / LIGHTNING_SLOT_S);
  const localT = wrappedT - bucket * LIGHTNING_SLOT_S;
  const seedInt = Math.floor(clamp01(seedUnit) * 16_777_216);
  const triggerRoll = hashU32(seedInt, bucket);
  const stormProx = 1 - smoothstep(4_000, 32_000, stormCellDistM);
  const stormChance = clamp(0.15 + 0.45 * stormProx * precipRate, 0, 0.65);
  if (triggerRoll > stormChance) return 0;

  const onset = 0.45 + 1.8 * hashU32(seedInt ^ 0x45d9f3b, bucket);
  const dt = localT - onset;
  if (dt < 0 || dt > 0.85) return 0;

  const envelope = smoothstep(0, 0.03, dt) * Math.exp(-dt / LIGHTNING_DECAY_S);
  return clamp(
    LIGHTNING_MAX_INTENSITY * stormProx * clamp01(precipRate) * envelope,
    0,
    LIGHTNING_MAX_INTENSITY,
  );
}

/** Evaluates deterministic visual parameters from `RingSpec` (or external `WeatherRenderSample`) into `out`. */
export function evaluateWeatherVisualInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camH: number,
  timeS: number,
  yawRad: number,
  sample: WeatherRenderSample | null,
  override: WeatherDebugOverride | null,
  out: WeatherVisualState,
  cylinderSources: boolean,
  pitchRad = 0,
  coupledDefault = 0,
): WeatherVisualState {
  const safeS = Number.isFinite(camAbsS) ? camAbsS : 0;
  const safeU = Number.isFinite(camU) ? camU : 0;
  const safeH = Number.isFinite(camH) ? camH : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const safePitch = Number.isFinite(pitchRad)
    ? clamp(pitchRad, -Math.PI * 0.49, Math.PI * 0.49)
    : 0;
  const atmoDensity = clamp01(ring.atmosphere?.density ?? 0);
  const gravityG = Number.isFinite(ring.gravityG) ? ring.gravityG : 1;
  const scaleH = EARTH_SCALE_HEIGHT_M / Math.max(0.05, gravityG);
  const expDensity = Math.exp(-Math.max(0, safeH) / scaleH);
  const rawAirDensity = atmoDensity <= 0 ? 0 : expDensity * Math.min(1, atmoDensity);

  // Camera horizontal basis in `(s, u)` plane matches `camera.ts` convention (`fwd=(cos, sin)`, `right=(-sin, cos)`).
  out.camRightS = -Math.sin(safeYaw);
  out.camRightU = Math.cos(safeYaw);
  out.camFwdS = Math.cos(safeYaw);
  out.camFwdU = Math.sin(safeYaw);
  out.camPitchRad = safePitch;

  const coupledStrength =
    override?.coupledStrength !== undefined && Number.isFinite(override.coupledStrength)
      ? clamp01(override.coupledStrength)
      : sample?.coupledStrength !== undefined && Number.isFinite(sample.coupledStrength)
        ? clamp01(sample.coupledStrength)
        : clamp01(coupledDefault);
  const stormAzRad =
    override?.stormAzRad !== undefined && Number.isFinite(override.stormAzRad)
      ? override.stormAzRad
      : sample?.stormAzRad !== undefined && Number.isFinite(sample.stormAzRad)
        ? sample.stormAzRad
        : null;

  const effectiveAir =
    override?.airDensity !== undefined && Number.isFinite(override.airDensity)
      ? clamp01(override.airDensity)
      : sample !== null && Number.isFinite(sample.airDensity)
        ? clamp01(sample.airDensity) * (atmoDensity <= WEATHER_VACUUM_DENSITY_CUTOFF ? 0 : 1)
        : rawAirDensity;

  if (effectiveAir <= WEATHER_VACUUM_DENSITY_CUTOFF || safeH > THIN_AIR_FACTOR * scaleH) {
    out.precipKind = 'none';
    out.precipKindCode = 0;
    out.precipRate = 0;
    out.windS_mps = 0;
    out.windU_mps = 0;
    out.wetSurface = 0;
    out.lightningFlash = 0;
    out.airDensity = effectiveAir;
    out.stormIntensity = 0;
    out.hazeStrength = 0;
    out.coupledStrength = 0;
    out.stormAzRad = null;
    return out;
  }

  const seedU = weatherSeedUnit(ring.seed);
  const capped = ring.ends === 'caps';
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 8_000;
  const deckScale = capped ? Math.min(1, radiusM / 6_250) : 1;
  const cloudFadeStartM = CLOUD_PRECIP_FADE_START_M * deckScale;
  const cloudFadeEndM = CLOUD_PRECIP_CEILING_M * deckScale;
  const cloudAltAtten = 1 - smoothstep(cloudFadeStartM, cloudFadeEndM, Math.max(0, safeH));

  let kind: PrecipKind = 'none';
  let rate = 0;
  let windS = 0;
  let windU = 0;
  let stormDistM = Number.POSITIVE_INFINITY;

  if (sample !== null) {
    kind = sample.precipKind;
    rate = clamp01(sample.precipRate) * cloudAltAtten;
    windS = Number.isFinite(sample.windS_mps) ? sample.windS_mps : 0;
    windU = Number.isFinite(sample.windU_mps) ? sample.windU_mps : 0;
    stormDistM = Number.isFinite(sample.stormCellDistM)
      ? Math.max(0, sample.stormCellDistM)
      : Number.POSITIVE_INFINITY;
  } else if (cloudAltAtten > 1e-4) {
    // Lightweight Layer-6 analytical storm cell approximation aligned with light irradiance when
    // no external `@arcward/worldgen` weather bridge pushed a sample yet.
    const light = frameLightAtInto(ring, safeS, safeU, safeTime, lightScratch, cylinderSources);
    const circ = Math.max(1, ring.circumferenceM);
    const halfW = Math.max(1, ring.widthM * 0.5);
    const sWrapped = floorMod(safeS - 14 * safeTime, circ);
    const synAngle = (sWrapped / circ) * TWO_PI * 12 + seedU * TWO_PI;
    const wave = 0.5 + 0.5 * Math.sin(synAngle) * Math.cos((safeU / halfW) * 3.1 + 0.5);
    const rimProx = 1 - smoothstep(0, 8 * scaleH, Math.max(0, halfW - Math.abs(safeU)));
    const rawDrive = wave * 0.62 + rimProx * 0.26;
    windS = 7.5 + 8 * Math.sin(synAngle * 0.7);
    windU = (safeU >= 0 ? -1 : 1) * rimProx * 8 + 2.5 * Math.cos(synAngle);

    if (rawDrive > 0.64) {
      rate = clamp01((rawDrive - 0.64) * 2.4) * cloudAltAtten;
      const roughTemp = 15 - safeH * 0.0065 - (1 - light.skyLight) * 6;
      kind = roughTemp <= 0.5 ? 'snow' : ring.oceanFraction < 0.08 ? 'dust' : 'rain';
      stormDistM = rate > 0.55 ? (1 - rate) * 35_000 : Number.POSITIVE_INFINITY;
    }
  }

  if (override?.precipKind !== undefined) kind = override.precipKind;
  if (override?.precipRate !== undefined && Number.isFinite(override.precipRate)) {
    rate = clamp01(override.precipRate);
  }
  if (override?.windS_mps !== undefined && Number.isFinite(override.windS_mps)) {
    windS = override.windS_mps;
  }
  if (override?.windU_mps !== undefined && Number.isFinite(override.windU_mps)) {
    windU = override.windU_mps;
  }
  if (override?.stormCellDistM !== undefined) {
    stormDistM = Number.isFinite(override.stormCellDistM)
      ? Math.max(0, override.stormCellDistM)
      : Number.POSITIVE_INFINITY;
  }

  if (kind === 'none' || rate <= 1e-4) {
    kind = 'none';
    rate = 0;
  }

  const wetDefault = kind === 'rain' ? clamp01(rate * 0.85) : 0;
  const wetSurface =
    override?.wetSurface !== undefined && Number.isFinite(override.wetSurface)
      ? clamp01(override.wetSurface)
      : wetDefault;

  const flashDefault =
    kind === 'rain' ? evaluateLightningPulse(seedU, safeTime, stormDistM, rate, effectiveAir) : 0;
  const lightningFlash =
    override?.lightningFlash !== undefined && Number.isFinite(override.lightningFlash)
      ? clamp(override.lightningFlash, 0, LIGHTNING_MAX_INTENSITY)
      : flashDefault;

  out.precipKind = kind;
  out.precipKindCode = precipKindToCode(kind);
  out.precipRate = rate;
  out.windS_mps = clamp(windS, -80, 80);
  out.windU_mps = clamp(windU, -80, 80);
  out.wetSurface = wetSurface;
  out.lightningFlash = lightningFlash;
  out.airDensity = effectiveAir;
  out.stormIntensity = Number.isFinite(stormDistM) ? 1 - smoothstep(2_000, 32_000, stormDistM) : 0;
  out.hazeStrength = clamp01((ring.atmosphere?.haze ?? 0) * 0.5 + rate * 0.35);
  out.coupledStrength = coupledStrength;
  out.stormAzRad = stormAzRad;
  return out;
}

/** Packs `WeatherVisualState` cleanly into 24 strictly finite `float32` scalars for the GPU uniform buffer. */
export function packWeatherUniforms(
  out: Float32Array,
  visual: Readonly<WeatherVisualState>,
  camHeightM: number,
  wrappedTimeS: number,
  seedUnit: number,
  starColor: readonly [number, number, number],
): void {
  const safeH = Number.isFinite(camHeightM) ? camHeightM : 0;
  const safeT = Number.isFinite(wrappedTimeS) ? floorMod(wrappedTimeS, 3600) : 0;
  const safeSeed = clamp01(seedUnit);

  // metrics: (precipKindCode, precipRate, wetSurface, lightningFlash)
  out[0] = visual.precipKindCode;
  out[1] = visual.precipRate;
  out[2] = visual.wetSurface;
  out[3] = visual.lightningFlash;

  // windAndEnv: (windS_mps, windU_mps, airDensity, wrappedTimeS)
  out[4] = visual.windS_mps;
  out[5] = visual.windU_mps;
  out[6] = visual.airDensity;
  out[7] = safeT;

  // camera: (camHeightM, camRightS, camRightU, seedUnit)
  out[8] = safeH;
  out[9] = visual.camRightS;
  out[10] = visual.camRightU;
  out[11] = safeSeed;

  // tint: starlight-coupled RGB precipitation albedo + haze strength
  const sr = clamp(Number.isFinite(starColor?.[0]) ? (starColor?.[0] ?? 1) : 1, 0.25, 1.5);
  const sg = clamp(Number.isFinite(starColor?.[1]) ? (starColor?.[1] ?? 1) : 1, 0.25, 1.5);
  const sb = clamp(Number.isFinite(starColor?.[2]) ? (starColor?.[2] ?? 1) : 1, 0.25, 1.5);
  if (visual.precipKindCode === 3) {
    // Warm golden-ochre blown sand/dust sheet.
    out[12] = 0.82 * sr;
    out[13] = 0.66 * sg;
    out[14] = 0.44 * sb;
  } else if (visual.precipKindCode === 2) {
    // Crisp blue-white sunlit snow crystal tint.
    out[12] = 0.88 * sr;
    out[13] = 0.92 * sg;
    out[14] = 1.0 * sb;
  } else {
    // Cool translucent storm rainwater streaks.
    out[12] = 0.72 * sr;
    out[13] = 0.8 * sg;
    out[14] = 0.92 * sb;
  }
  out[15] = visual.hazeStrength;

  // storm: (stormIntensity, cosAzimuth, sinAzimuth, rainSheen)
  const flashAz =
    visual.stormAzRad !== null && Number.isFinite(visual.stormAzRad)
      ? visual.stormAzRad
      : TWO_PI * floorMod(safeSeed * 13.37 + Math.floor(safeT / LIGHTNING_SLOT_S) * 0.37, 1);
  out[16] = visual.stormIntensity;
  out[17] = Math.cos(flashAz);
  out[18] = Math.sin(flashAz);
  out[19] = visual.wetSurface * 0.45;

  // coupled: (coupledStrength [0..1], camFwdS, camFwdU, camPitchRad)
  out[20] = clamp01(visual.coupledStrength);
  out[21] = Number.isFinite(visual.camFwdS) ? visual.camFwdS : 1;
  out[22] = Number.isFinite(visual.camFwdU) ? visual.camFwdU : 0;
  out[23] = Number.isFinite(visual.camPitchRad) ? visual.camPitchRad : 0;
}
