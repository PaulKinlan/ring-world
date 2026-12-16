// CPU reference math, constants, ring exposure range derivation, and histogram reduction helpers.
import type { Quality, RingSpec } from '@arcward/core';

export const HISTOGRAM_BINS = 64;
/** Sample-space tile dimensions covered per `csHistogram` workgroup (`(16, 2, 1)` threads x `1x8`). */
export const HISTOGRAM_WORKGROUP_X = 16;
export const HISTOGRAM_WORKGROUP_Y = 16;
export const HISTOGRAM_BUFFER_BYTES = HISTOGRAM_BINS * 4;
/** `[adaptedExposure, prevExposure, targetExposure, adaptedLog2Lum]` (vec4<f32>). */
export const EXPOSURE_STATE_BYTES = 16;
/** 5 vec4<f32> uniforms matching `ExposureParams` in WGSL. */
export const EXPOSURE_PARAMS_FLOATS = 20;
export const EXPOSURE_PARAMS_BYTES = EXPOSURE_PARAMS_FLOATS * 4;

export interface ExposureRange {
  readonly minLog2Lum: number;
  readonly maxLog2Lum: number;
  readonly minExposure: number;
  readonly maxExposure: number;
}

export interface ExposureConfig {
  /** Lower cumulative fraction excluded from exposure metering (default 0.50). */
  readonly lowPercentile: number;
  /** Upper cumulative fraction excluded from exposure metering (default 0.90). */
  readonly highPercentile: number;
  /** Time constant (seconds) adapting to brighter scenes (luminance up, exposure down). */
  readonly adaptUpTauS: number;
  /** Time constant (seconds) adapting to darker scenes (luminance down, exposure up). */
  readonly adaptDownTauS: number;
  /** Middle-grey key value mapped after multiplying scene radiance by exposure. */
  readonly keyValue: number;
  /** Multiplier applied to `star.angularRadiusRad` to exclude the star disc and inner aureole. */
  readonly starExclusionScale: number;
  /** Exposure returned when the histogram holds no valid samples. */
  readonly defaultExposure: number;
}

export const DEFAULT_EXPOSURE_CONFIG: Readonly<ExposureConfig> = {
  lowPercentile: 0.5,
  highPercentile: 0.9,
  adaptUpTauS: 1.0,
  adaptDownTauS: 3.0,
  // Calibrated for the upper 50th–90th percentile metering window (lit midtones / sky rather than
  // full-frame average): grounded at 0.34 (~0.5 EV deeper than 0.48, #1073) so hillside meadows
  // and cliffs retain rich shadow contrast instead of auto-boosting into washed-out pastel while
  // leaving sunlit clouds headroom on the ACES filmic shoulder.
  keyValue: 0.34,
  starExclusionScale: 3.0,
  defaultExposure: 1.0,
};

export type ExposureEvalConfig = ExposureConfig & ExposureRange;

export interface HistogramSample {
  readonly luminance: number;
  readonly rayDir?: readonly [number, number, number];
}

export interface HistogramTargetResult {
  readonly targetExposure: number;
  readonly avgLuminance: number;
  readonly avgLog2Lum: number;
  readonly totalCount: number;
  readonly usedCount: number;
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Rec.709 linear luminance. */
export function luminanceRec709(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Lower log2 luminance floor used to cap automatic dark-adaptation gain (`maxExposure`).
 * Decoupled from the 64-bin histogram floor (`minLog2Lum`, down to `-8..-10`) so dark sky
 * and shadow samples are still binned without boosting night scenes (~0.006 linear sky glow)
 * by ~80x–490x into bright washed-out daylight (#579), while keeping dusk/shaded midground
 * luminance (`>= 0.25`, `-2 EV`) completely unclamped.
 */
export const DEFAULT_MIN_EXPOSURE_LOG2 = -2.4;
/** Maximum extra negative log2 exposure floor shift granted to dim degraded artificial rings. */
export const MIN_ARTIFICIAL_EXPOSURE_SHIFT_LOG2 = -0.75;

/**
 * Derives the 64-bin log2 luminance window strictly from physical `RingSpec` data (never
 * switching on `ring.ringClass`, respecting decision `2026-12-08-open-ring-classes`).
 */
export function exposureRangeForRing(
  ring: RingSpec,
  keyValue: number = DEFAULT_EXPOSURE_CONFIG.keyValue,
): ExposureRange {
  const safeKey =
    Number.isFinite(keyValue) && keyValue > 0 ? keyValue : DEFAULT_EXPOSURE_CONFIG.keyValue;
  let minLog2 = -8.0;
  let maxLog2 = 8.0;
  let artificialFloorShift = 0.0;
  const light = ring?.light;
  if (light?.kind === 'squares') {
    // Shadow-plate rings pair deep abrupt dusk/eclipse under the plate with a bright lit arch.
    minLog2 = -9.0;
    maxLog2 = 9.0;
  } else if (light?.kind === 'artificial') {
    const rawCond = light.artificial?.condition;
    const cond =
      typeof rawCond === 'number' && Number.isFinite(rawCond) ? clamp(rawCond, 0.125, 1.0) : 1.0;
    const condShift = Math.log2(cond);
    minLog2 = -10.0 + condShift;
    maxLog2 = 6.0 + 0.5 * condShift;
    artificialFloorShift = clamp(condShift * 0.25, MIN_ARTIFICIAL_EXPOSURE_SHIFT_LOG2, 0.0);
  }
  const rawLum = ring?.star?.luminositySun;
  const safeLum =
    typeof rawLum === 'number' && Number.isFinite(rawLum) ? Math.max(rawLum, 0.005) : 1.0;
  const lumShift = clamp(Math.log2(safeLum) * 0.25, -2.0, 2.0);
  const minLog2Lum = minLog2 + lumShift;
  const maxLog2Lum = maxLog2 + lumShift;
  const minExposureLog2 = clamp(
    DEFAULT_MIN_EXPOSURE_LOG2 + artificialFloorShift,
    minLog2Lum,
    maxLog2Lum,
  );
  const minExposure = safeKey / 2 ** maxLog2Lum;
  const maxExposure = safeKey / 2 ** minExposureLog2;
  return { minLog2Lum, maxLog2Lum, minExposure, maxExposure };
}

/** Pixel sampling stride for the compute histogram; keeps full accuracy on small test textures. */
export function histogramStrideForQuality(
  _quality: Quality,
  width: number,
  height: number,
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return 1;
  const minDim = Math.min(width, height);
  if (minDim < 256) return 1;
  if (minDim >= 900) return 32;
  return minDim >= 512 ? 24 : 16;
}

/** Maps linear HDR luminance to a histogram bucket in `[0, 63]`, or `-1` if excluded. */
export function luminanceToBin(
  lum: number,
  minLog2Lum: number,
  maxLog2Lum: number,
  starRadianceCutoff: number = Number.POSITIVE_INFINITY,
): number {
  if (!Number.isFinite(minLog2Lum) || !Number.isFinite(maxLog2Lum)) return -1;
  const cutoff = Number.isNaN(starRadianceCutoff) ? Number.POSITIVE_INFINITY : starRadianceCutoff;
  if (!Number.isFinite(lum) || lum <= 0 || lum > cutoff) return -1;
  const invRange = 1 / Math.max(maxLog2Lum - minLog2Lum, 1e-6);
  const t = clamp((Math.log2(lum) - minLog2Lum) * invRange, 0, 1);
  return Math.min(HISTOGRAM_BINS - 1, Math.floor(t * HISTOGRAM_BINS));
}

/** Log2 luminance at the midpoint of bucket `bin` (`0..63`). */
export function binCenterLog2(bin: number, minLog2Lum: number, maxLog2Lum: number): number {
  const binWidth = (maxLog2Lum - minLog2Lum) / HISTOGRAM_BINS;
  return minLog2Lum + (bin + 0.5) * binWidth;
}

/** Returns true when a camera view ray falls inside the star disc plus its exclusion margin. */
export function isInsideStarDisc(
  rayDir: readonly [number, number, number],
  sunDir: readonly [number, number, number],
  sunVisible: number,
  angularRadiusRad: number,
  exclusionScale: number = DEFAULT_EXPOSURE_CONFIG.starExclusionScale,
): boolean {
  if (
    !rayDir ||
    !sunDir ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= 0 ||
    !Number.isFinite(angularRadiusRad) ||
    angularRadiusRad <= 0
  ) {
    return false;
  }
  const rLen = Math.hypot(rayDir[0], rayDir[1], rayDir[2]);
  const sLen = Math.hypot(sunDir[0], sunDir[1], sunDir[2]);
  if (!Number.isFinite(rLen) || !Number.isFinite(sLen) || rLen <= 1e-6 || sLen <= 1e-6) {
    return false;
  }
  const cosAngle =
    (rayDir[0] / rLen) * (sunDir[0] / sLen) +
    (rayDir[1] / rLen) * (sunDir[1] / sLen) +
    (rayDir[2] / rLen) * (sunDir[2] / sLen);
  const safeScale = Number.isFinite(exclusionScale)
    ? Math.max(exclusionScale, 1)
    : DEFAULT_EXPOSURE_CONFIG.starExclusionScale;
  const cutoffAngle = Math.min(Math.PI, angularRadiusRad * safeScale);
  return cosAngle > Math.cos(cutoffAngle);
}

/** CPU reference builder matching `csHistogram` in `exposure.wgsl`. */
export function buildLuminanceHistogram(
  samples: readonly HistogramSample[],
  range: ExposureRange,
  opts?: {
    sunDir?: readonly [number, number, number];
    sunVisible?: number;
    angularRadiusRad?: number;
    exclusionScale?: number;
    starRadianceCutoff?: number;
  },
): Uint32Array {
  const bins = new Uint32Array(HISTOGRAM_BINS);
  if (!samples || !range) return bins;
  const cutoff = opts?.starRadianceCutoff ?? 2 ** (range.maxLog2Lum + 4);
  const sunDir = opts?.sunDir;
  const sunVisible = opts?.sunVisible ?? 0;
  const angularRadius = opts?.angularRadiusRad ?? 0;
  const exclusionScale = opts?.exclusionScale ?? DEFAULT_EXPOSURE_CONFIG.starExclusionScale;

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    if (!sample) continue;
    if (
      sunDir &&
      sample.rayDir &&
      isInsideStarDisc(sample.rayDir, sunDir, sunVisible, angularRadius, exclusionScale)
    ) {
      continue;
    }
    const bin = luminanceToBin(sample.luminance, range.minLog2Lum, range.maxLog2Lum, cutoff);
    if (bin >= 0) bins[bin] = (bins[bin] ?? 0) + 1;
  }
  return bins;
}

/** CPU reference reduction matching `csReduce` (exact overlap across `[lowPercentile, highPercentile]`). */
const MIN_LOG2_CLAMP = -60;
const MAX_LOG2_CLAMP = 60;
const MIN_EXPOSURE_F32 = 1e-30;
const MAX_EXPOSURE_F32 = 1e30;

export function clampPositiveExposure(value: number, fallback: number): number {
  const safe = Number.isFinite(value) && value > 0 ? value : fallback;
  return clamp(safe, MIN_EXPOSURE_F32, MAX_EXPOSURE_F32);
}

export function resolveExposureBounds(
  minLogRaw: number,
  maxLogRaw: number,
  minExpRaw: number | undefined,
  maxExpRaw: number | undefined,
  keyValue: number,
): { minLog: number; maxLog: number; minExp: number; maxExp: number } {
  const minLog = clamp(finiteOr(minLogRaw, -8), MIN_LOG2_CLAMP, MAX_LOG2_CLAMP - 1e-3);
  const maxLog = clamp(
    Math.max(finiteOr(maxLogRaw, 8), minLog + 1e-6),
    minLog + 1e-6,
    MAX_LOG2_CLAMP,
  );
  const derivedMinExp = clampPositiveExposure(keyValue / 2 ** maxLog, MIN_EXPOSURE_F32);
  const derivedMaxExp = clampPositiveExposure(keyValue / 2 ** minLog, MAX_EXPOSURE_F32);
  const rawMinExp =
    minExpRaw !== undefined && Number.isFinite(minExpRaw) && minExpRaw > 0
      ? clamp(minExpRaw, MIN_EXPOSURE_F32, MAX_EXPOSURE_F32)
      : derivedMinExp;
  const rawMaxExp =
    maxExpRaw !== undefined && Number.isFinite(maxExpRaw) && maxExpRaw > 0
      ? clamp(maxExpRaw, MIN_EXPOSURE_F32, MAX_EXPOSURE_F32)
      : derivedMaxExp;
  return {
    minLog,
    maxLog,
    minExp: Math.min(rawMinExp, rawMaxExp),
    maxExp: Math.max(rawMinExp, rawMaxExp),
  };
}

export function computeHistogramTarget(
  bins: ArrayLike<number>,
  config: ExposureEvalConfig,
): HistogramTargetResult {
  const safeCfg = config ?? (DEFAULT_EXPOSURE_CONFIG as unknown as ExposureEvalConfig);
  const keyValue =
    Number.isFinite(safeCfg.keyValue) && safeCfg.keyValue > 0
      ? safeCfg.keyValue
      : DEFAULT_EXPOSURE_CONFIG.keyValue;
  const { minLog, maxLog, minExp, maxExp } = resolveExposureBounds(
    safeCfg.minLog2Lum,
    safeCfg.maxLog2Lum,
    safeCfg.minExposure,
    safeCfg.maxExposure,
    keyValue,
  );
  const defaultExp = clampPositiveExposure(
    safeCfg.defaultExposure,
    DEFAULT_EXPOSURE_CONFIG.defaultExposure,
  );
  const lowPct = clamp(
    finiteOr(safeCfg.lowPercentile, DEFAULT_EXPOSURE_CONFIG.lowPercentile),
    0,
    1,
  );
  const highPct = clamp(
    Math.max(finiteOr(safeCfg.highPercentile, DEFAULT_EXPOSURE_CONFIG.highPercentile), lowPct),
    0,
    1,
  );

  let maxBin = 0;
  let rawTotal = 0;
  const binLen = bins ? Math.min(HISTOGRAM_BINS, bins.length ?? 0) : 0;
  for (let i = 0; i < binLen; i++) {
    const raw = bins[i] ?? 0;
    if (Number.isFinite(raw) && raw > 0) {
      if (raw > maxBin) maxBin = raw;
      rawTotal += raw;
    }
  }
  if (maxBin <= 0) {
    const targetExposure = clamp(defaultExp, minExp, maxExp);
    const avgLuminance = keyValue / Math.max(targetExposure, 1e-6);
    return {
      targetExposure,
      avgLuminance,
      avgLog2Lum: Math.log2(Math.max(avgLuminance, 1e-12)),
      totalCount: 0,
      usedCount: 0,
    };
  }

  // Scale down huge finite bin counts so cumulative sums and percentile overlaps never overflow to Infinity - Infinity.
  const invScale = Number.isFinite(rawTotal) ? 1 : 1 / maxBin;
  let scaledTotal = 0;
  if (invScale === 1) {
    scaledTotal = rawTotal;
  } else {
    for (let i = 0; i < HISTOGRAM_BINS; i++) {
      const raw = bins[i] ?? 0;
      if (Number.isFinite(raw) && raw > 0) scaledTotal += raw * invScale;
    }
  }
  const totalCount = Number.isFinite(rawTotal) ? rawTotal : Number.MAX_VALUE;

  const loCount = scaledTotal * lowPct;
  const hiCount = scaledTotal * highPct;
  let accum = 0;
  let weightedLog2 = 0;
  let scaledUsed = 0;
  for (let i = 0; i < HISTOGRAM_BINS; i++) {
    const raw = bins[i] ?? 0;
    const c = Number.isFinite(raw) && raw > 0 ? raw * invScale : 0;
    const next = accum + c;
    const overlap = Math.max(0, Math.min(next, hiCount) - Math.max(accum, loCount));
    if (overlap > 0) {
      weightedLog2 += binCenterLog2(i, minLog, maxLog) * overlap;
      scaledUsed += overlap;
    }
    accum = next;
  }
  if (scaledUsed <= 0) {
    const targetExposure = clamp(defaultExp, minExp, maxExp);
    const avgLuminance = keyValue / Math.max(targetExposure, 1e-6);
    return {
      targetExposure,
      avgLuminance,
      avgLog2Lum: Math.log2(Math.max(avgLuminance, 1e-12)),
      totalCount,
      usedCount: 0,
    };
  }
  const usedCount = invScale === 1 ? scaledUsed : Math.min(scaledUsed * maxBin, Number.MAX_VALUE);
  const avgLog2Lum = weightedLog2 / scaledUsed;
  const avgLuminance = 2 ** avgLog2Lum;
  const targetExposure = clamp(keyValue / Math.max(avgLuminance, 1e-6), minExp, maxExp);
  return { targetExposure, avgLuminance, avgLog2Lum, totalCount, usedCount };
}

/**
 * Exponential adaptation in log2 exposure stops, matching `csReduce`.
 * `adaptUpTauS` (~1 s) applies when the scene brightens (`targetExposure < currentExposure`);
 * `adaptDownTauS` (~3 s) applies when the scene darkens (`targetExposure > currentExposure`).
 */
export function adaptExposure(
  currentExposure: number,
  targetExposure: number,
  dtS: number,
  adaptUpTauS: number = DEFAULT_EXPOSURE_CONFIG.adaptUpTauS,
  adaptDownTauS: number = DEFAULT_EXPOSURE_CONFIG.adaptDownTauS,
): number {
  if (!Number.isFinite(targetExposure) || targetExposure <= 0) return currentExposure;
  if (!Number.isFinite(currentExposure) || currentExposure <= 0) return targetExposure;
  if (!Number.isFinite(dtS) || dtS <= 0) return currentExposure;
  const tau = targetExposure < currentExposure ? adaptUpTauS : adaptDownTauS;
  if (!Number.isFinite(tau) || tau <= 0) return targetExposure;
  const alpha = 1 - Math.exp(-dtS / tau);
  const curLog = Math.log2(currentExposure);
  const tgtLog = Math.log2(targetExposure);
  return 2 ** (curLog + (tgtLog - curLog) * alpha);
}
