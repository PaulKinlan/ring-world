// Automatic exposure from a 64-bin log2 luminance histogram in compute (docs/tasks/render-post.md).
// Targets the weighted geometric mean between the 50th and 90th percentiles, excludes pixels inside
// the star disc and extreme star-disc emitters, and adapts asymmetrically in log2 stops (~1 s up
// when the scene brightens, ~3 s down when the scene darkens) to match eye adaptation without pump.
import { FRAME_UNIFORMS_WGSL, type Quality, type RingSpec } from '@arcward/core';
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import exposureHistogramBodyWgsl from './exposure.wgsl?raw';

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
const GPU_BUF_COPY_SRC = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;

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

/** Composed WGSL module for the histogram accumulation compute pass. */
export const EXPOSURE_HISTOGRAM_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, exposureHistogramBodyWgsl);

const EXPOSURE_REDUCE_HEADER_WGSL = /* wgsl */ `
const HISTOGRAM_BINS: u32 = 64u;

struct ExposureParams {
  logRange: vec4<f32>,
  percentiles: vec4<f32>,
  limits: vec4<f32>,
  sampling: vec4<f32>,
  star: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: ExposureParams;
@group(0) @binding(1) var<storage, read_write> histogram: array<atomic<u32>, 64>;
@group(0) @binding(2) var<storage, read_write> state: array<vec4<f32>, 1>;
@group(0) @binding(3) var<storage, read_write> histogramSnapshot: array<u32, 64>;
`;

const EXPOSURE_ADAPT_TAIL_WGSL = /* wgsl */ `
  let dt = params.limits.x;
  var adapted = prev;
  if (params.sampling.w > 0.5 || prevRaw <= 0.0) {
    adapted = targetExp;
  } else if (dt > 0.0) {
    // Lower target exposure means scene luminance rose (light adaptation -> adaptUpTauS).
    let tau = select(params.percentiles.w, params.percentiles.z, targetExp < prev);
    if (tau <= 0.0) {
      adapted = targetExp;
    } else {
      let alpha = 1.0 - exp(-dt / tau);
      let curLog = log2(max(prev, 1e-6));
      let tgtLog = log2(max(targetExp, 1e-6));
      adapted = clamp(exp2(mix(curLog, tgtLog, alpha)), loExp, hiExp);
    }
  }

  let adaptedLog2Lum = log2(max(params.logRange.w / max(adapted, 1e-6), 1e-12));
  state[0] = vec4<f32>(adapted, prev, targetExp, adaptedLog2Lum);
`;

/**
 * Builds the single-workgroup 64-bin percentile reduction & adaptation WGSL (`csReduce`).
 * When `useSubgroups` is true (requires `subgroups` with `subgroupMinSize >= 32`, Refs #4798),
 * replaces `sharedBins[64]` and both serial 64-step lane-0 loops with parallel integer
 * `subgroupExclusiveAdd` + `subgroupAdd` reductions across all 64 lanes.
 */
export function buildExposureReduceWgsl(useSubgroups = false): string {
  if (!useSubgroups) {
    return /* wgsl */ `${EXPOSURE_REDUCE_HEADER_WGSL}
var<workgroup> sharedBins: array<u32, 64>;

@compute @workgroup_size(64, 1, 1)
fn csReduce(@builtin(local_invocation_index) li: u32) {
  let binCount = atomicExchange(&histogram[li], 0u);
  sharedBins[li] = binCount;
  histogramSnapshot[li] = binCount;
  workgroupBarrier();

  if (li != 0u) {
    return;
  }

  var total = 0.0;
  for (var i = 0u; i < HISTOGRAM_BINS; i++) {
    total += f32(sharedBins[i]);
  }

  let prevRaw = state[0].x;
  let prev = select(params.limits.w, prevRaw, prevRaw > 0.0);
  let loExp = min(params.limits.y, params.limits.z);
  let hiExp = max(params.limits.y, params.limits.z);
  var targetExp = prev;
  let minLog2 = params.logRange.x;
  let rangeLog2 = params.logRange.y - minLog2;
  let binWidth = rangeLog2 / f32(HISTOGRAM_BINS);

  if (total > 0.0) {
    let loCount = total * params.percentiles.x;
    let hiCount = total * max(params.percentiles.y, params.percentiles.x);
    var accum = 0.0;
    var weightedLog2 = 0.0;
    var weightSum = 0.0;
    for (var i = 0u; i < HISTOGRAM_BINS; i++) {
      let c = f32(sharedBins[i]);
      let next = accum + c;
      let overlap = max(0.0, min(next, hiCount) - max(accum, loCount));
      if (overlap > 0.0) {
        let centerLog2 = minLog2 + (f32(i) + 0.5) * binWidth;
        weightedLog2 += centerLog2 * overlap;
        weightSum += overlap;
      }
      accum = next;
    }
    if (weightSum > 0.0) {
      let avgLum = exp2(weightedLog2 / weightSum);
      targetExp = clamp(params.logRange.w / max(avgLum, 1e-6), loExp, hiExp);
    }
  } else if (params.sampling.w > 0.5) {
    targetExp = clamp(params.limits.w, loExp, hiExp);
  }
${EXPOSURE_ADAPT_TAIL_WGSL}
}
`;
  }

  return /* wgsl */ `enable subgroups;
${EXPOSURE_REDUCE_HEADER_WGSL}
var<workgroup> wgSgTotals: array<u32, 2>;
var<workgroup> wgSgWeighted: array<f32, 2>;
var<workgroup> wgSgWeightSum: array<f32, 2>;

@compute @workgroup_size(64, 1, 1)
fn csReduce(
  @builtin(local_invocation_index) li: u32,
  @builtin(subgroup_invocation_id) sgId: u32,
  @builtin(subgroup_size) sgSize: u32,
) {
  let twoGroups = sgSize < HISTOGRAM_BINS;
  let sgHalf = select(0u, min(subgroupBroadcastFirst(li) >> 5u, 1u), twoGroups);
  let binIdx = select(sgId, (sgHalf << 5u) + sgId, twoGroups);

  let binCount = atomicExchange(&histogram[binIdx], 0u);
  histogramSnapshot[binIdx] = binCount;

  let sgExcl = subgroupExclusiveAdd(binCount);
  let sgIncl = sgExcl + binCount;
  let sgTotal = subgroupAdd(binCount);
  if (sgId == 0u) {
    wgSgTotals[sgHalf] = sgTotal;
  }
  workgroupBarrier();

  let totalU = select(wgSgTotals[0], wgSgTotals[0] + wgSgTotals[1], twoGroups);
  let sgBaseU = select(0u, wgSgTotals[0], twoGroups && sgHalf == 1u);
  let total = f32(totalU);

  var laneWeighted = 0.0;
  var laneWeight = 0.0;
  if (total > 0.0) {
    let loCount = total * params.percentiles.x;
    let hiCount = total * max(params.percentiles.y, params.percentiles.x);
    let accum = f32(sgBaseU + sgExcl);
    let next = f32(sgBaseU + sgIncl);
    let overlap = max(0.0, min(next, hiCount) - max(accum, loCount));
    if (overlap > 0.0) {
      let minLog2 = params.logRange.x;
      let binWidth = (params.logRange.y - minLog2) / f32(HISTOGRAM_BINS);
      let centerLog2 = minLog2 + (f32(binIdx) + 0.5) * binWidth;
      laneWeighted = centerLog2 * overlap;
      laneWeight = overlap;
    }
  }

  let sgWLog = subgroupAdd(laneWeighted);
  let sgWSum = subgroupAdd(laneWeight);
  if (sgId == 0u) {
    wgSgWeighted[sgHalf] = sgWLog;
    wgSgWeightSum[sgHalf] = sgWSum;
  }
  workgroupBarrier();

  if (li != 0u) {
    return;
  }

  let prevRaw = state[0].x;
  let prev = select(params.limits.w, prevRaw, prevRaw > 0.0);
  let loExp = min(params.limits.y, params.limits.z);
  let hiExp = max(params.limits.y, params.limits.z);
  var targetExp = prev;

  if (total > 0.0) {
    let weightedLog2 = select(wgSgWeighted[0], wgSgWeighted[0] + wgSgWeighted[1], twoGroups);
    let weightSum = select(wgSgWeightSum[0], wgSgWeightSum[0] + wgSgWeightSum[1], twoGroups);
    if (weightSum > 0.0) {
      let avgLum = exp2(weightedLog2 / weightSum);
      targetExp = clamp(params.logRange.w / max(avgLum, 1e-6), loExp, hiExp);
    }
  } else if (params.sampling.w > 0.5) {
    targetExp = clamp(params.limits.w, loExp, hiExp);
  }
${EXPOSURE_ADAPT_TAIL_WGSL}
}
`;
}

/** Standalone WGSL module for the single-workgroup 64-bin percentile reduction & adaptation pass. */
export const EXPOSURE_REDUCE_WGSL = buildExposureReduceWgsl(false);
/** Parallel SIMD32+ subgroup percentile reduction WGSL (`enable subgroups;`, Refs #4798). */
export const EXPOSURE_REDUCE_SUBGROUP_WGSL = buildExposureReduceWgsl(true);

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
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

function clampPositiveExposure(value: number, fallback: number): number {
  const safe = Number.isFinite(value) && value > 0 ? value : fallback;
  return clamp(safe, MIN_EXPOSURE_F32, MAX_EXPOSURE_F32);
}

function resolveExposureBounds(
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

export interface ExposureEncodeOptions {
  readonly frameUniforms: GPUBuffer;
  readonly sceneView: GPUTextureView;
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly dtS: number;
  readonly starAngularRadiusRad: number;
  readonly range: ExposureRange;
  readonly config?: ExposureConfig;
}

/** GPU compute implementation of the 64-bin histogram and temporal adaptation pass. */
export class ExposureStage {
  readonly histogramBuffer: GPUBuffer;
  /** Copy of the most recently reduced 64 bins (persisted after `histogramBuffer` is zeroed). */
  readonly histogramSnapshotBuffer: GPUBuffer;
  readonly stateBuffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #paramsBuffer: GPUBuffer;
  readonly #paramsData = new Float32Array(EXPOSURE_PARAMS_FLOATS);
  readonly #paramsWritten = new Float32Array(EXPOSURE_PARAMS_FLOATS).fill(Number.NaN);
  #lastUploadedBytes = 0;
  readonly #histLayout: GPUBindGroupLayout;
  readonly #histPipeline: GPUComputePipeline;
  readonly #reducePipeline: GPUComputePipeline;
  readonly #reduceBindGroup: GPUBindGroup;
  #usingSubgroupReduce = false;
  readonly #histPassDesc: GPUComputePassDescriptor = { label: 'post.exposure' };
  #histBindGroups = new WeakMap<GPUTextureView, { frame: GPUBuffer; group: GPUBindGroup }>();
  #histBindGroup: GPUBindGroup | null = null;
  #wgX = 1;
  #wgY = 1;
  #needsReset = true;
  #destroyed = false;

  constructor(device: GPUDevice) {
    this.#device = device;
    let paramsBuffer: GPUBuffer | null = null;
    let histogramBuffer: GPUBuffer | null = null;
    let histogramSnapshotBuffer: GPUBuffer | null = null;
    let stateBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'post.exposure.params',
        size: EXPOSURE_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      histogramBuffer = device.createBuffer({
        label: 'post.exposure.histogram',
        size: HISTOGRAM_BUFFER_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC | GPU_BUF_COPY_DST,
      });
      histogramSnapshotBuffer = device.createBuffer({
        label: 'post.exposure.histogram.snapshot',
        size: HISTOGRAM_BUFFER_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC,
      });
      stateBuffer = device.createBuffer({
        label: 'post.exposure.state',
        size: EXPOSURE_STATE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC | GPU_BUF_COPY_DST,
      });
      this.#paramsBuffer = paramsBuffer;
      this.histogramBuffer = histogramBuffer;
      this.histogramSnapshotBuffer = histogramSnapshotBuffer;
      this.stateBuffer = stateBuffer;
      const initLog2 = Math.log2(DEFAULT_EXPOSURE_CONFIG.keyValue);
      device.queue.writeBuffer(
        this.stateBuffer,
        0,
        new Float32Array([
          DEFAULT_EXPOSURE_CONFIG.defaultExposure,
          DEFAULT_EXPOSURE_CONFIG.defaultExposure,
          DEFAULT_EXPOSURE_CONFIG.defaultExposure,
          initLog2,
        ]),
      );

      this.#histLayout = device.createBindGroupLayout({
        label: 'post.exposure.histogram',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const reduceLayout = device.createBindGroupLayout({
        label: 'post.exposure.reduce',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });

      const histModule = device.createShaderModule({
        label: 'post.exposure.histogram',
        code: EXPOSURE_HISTOGRAM_WGSL,
      });
      this.#histPipeline = device.createComputePipeline({
        label: 'post.exposure.histogram',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#histLayout] }),
        compute: { module: histModule, entryPoint: 'csHistogram' },
      });
      const reducePipeLayout = device.createPipelineLayout({ bindGroupLayouts: [reduceLayout] });
      const buildReducePipeline = (useSubgroups: boolean): GPUComputePipeline => {
        const mod = device.createShaderModule({
          label: useSubgroups ? 'post.exposure.reduce.subgroups' : 'post.exposure.reduce',
          code: useSubgroups ? EXPOSURE_REDUCE_SUBGROUP_WGSL : EXPOSURE_REDUCE_WGSL,
        });
        return device.createComputePipeline({
          label: useSubgroups ? 'post.exposure.reduce.subgroups' : 'post.exposure.reduce',
          layout: reducePipeLayout,
          compute: { module: mod, entryPoint: 'csReduce' },
        });
      };
      if (deviceSupportsSubgroup32(device)) {
        try {
          this.#reducePipeline = buildReducePipeline(true);
          this.#usingSubgroupReduce = true;
        } catch {
          this.#reducePipeline = buildReducePipeline(false);
          this.#usingSubgroupReduce = false;
        }
      } else {
        this.#reducePipeline = buildReducePipeline(false);
        this.#usingSubgroupReduce = false;
      }
      this.#reduceBindGroup = device.createBindGroup({
        label: 'post.exposure.reduce',
        layout: reduceLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuffer } },
          { binding: 1, resource: { buffer: this.histogramBuffer } },
          { binding: 2, resource: { buffer: this.stateBuffer } },
          { binding: 3, resource: { buffer: this.histogramSnapshotBuffer } },
        ],
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      safeDestroy(histogramBuffer);
      safeDestroy(histogramSnapshotBuffer);
      safeDestroy(stateBuffer);
      throw err;
    }
  }

  /** True when `csReduce` uses the parallel SIMD32+ subgroup histogram reduction pipeline (#4798). */
  get usingSubgroupReduce(): boolean {
    return this.#usingSubgroupReduce;
  }

  /** Uniform bytes uploaded to the GPU on the most recent `prepare()` call (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** Requests the next reduction step to snap straight to the metered target exposure. */
  reset(): void {
    this.#needsReset = true;
  }

  /** Uploads uniforms and refreshes cached bind groups prior to `encodeIntoPass()`. */
  prepare(opts: ExposureEncodeOptions): void {
    if (this.#destroyed) return;
    const cfg = opts.config ?? DEFAULT_EXPOSURE_CONFIG;
    const width = Number.isFinite(opts.width) ? Math.max(1, Math.floor(opts.width)) : 1;
    const height = Number.isFinite(opts.height) ? Math.max(1, Math.floor(opts.height)) : 1;
    const stride = Number.isFinite(opts.stride) ? Math.max(1, Math.floor(opts.stride)) : 1;
    const keyValue =
      Number.isFinite(cfg.keyValue) && cfg.keyValue > 0
        ? cfg.keyValue
        : DEFAULT_EXPOSURE_CONFIG.keyValue;
    const {
      minLog: minLog2Lum,
      maxLog: maxLog2Lum,
      minExp: minExposure,
      maxExp: maxExposure,
    } = resolveExposureBounds(
      opts.range?.minLog2Lum ?? -8,
      opts.range?.maxLog2Lum ?? 8,
      opts.range?.minExposure,
      opts.range?.maxExposure,
      keyValue,
    );
    const invRange = 1 / Math.max(maxLog2Lum - minLog2Lum, 1e-6);
    const lowPct = clamp(finiteOr(cfg.lowPercentile, DEFAULT_EXPOSURE_CONFIG.lowPercentile), 0, 1);
    const highPct = clamp(
      Math.max(finiteOr(cfg.highPercentile, DEFAULT_EXPOSURE_CONFIG.highPercentile), lowPct),
      0,
      1,
    );
    const adaptUpTauS = Math.max(0, finiteOr(cfg.adaptUpTauS, DEFAULT_EXPOSURE_CONFIG.adaptUpTauS));
    const adaptDownTauS = Math.max(
      0,
      finiteOr(cfg.adaptDownTauS, DEFAULT_EXPOSURE_CONFIG.adaptDownTauS),
    );
    const dtS = Number.isFinite(opts.dtS) ? Math.max(0, opts.dtS) : 0;
    const defaultExposure = clampPositiveExposure(
      cfg.defaultExposure,
      DEFAULT_EXPOSURE_CONFIG.defaultExposure,
    );
    const starAngularRadiusRad =
      Number.isFinite(opts.starAngularRadiusRad) && opts.starAngularRadiusRad > 0
        ? opts.starAngularRadiusRad
        : 0;
    const starExclusionScale = Number.isFinite(cfg.starExclusionScale)
      ? Math.max(cfg.starExclusionScale, 1)
      : DEFAULT_EXPOSURE_CONFIG.starExclusionScale;
    const cutoffAngle =
      starAngularRadiusRad > 0 ? Math.min(Math.PI, starAngularRadiusRad * starExclusionScale) : 0;
    const starExclusionCos = cutoffAngle > 0 ? Math.cos(cutoffAngle) : 2.0;
    const starRadianceCutoff = Math.min(2 ** (maxLog2Lum + 4), 1e30);

    const p = this.#paramsData;
    p[0] = minLog2Lum;
    p[1] = maxLog2Lum;
    p[2] = invRange;
    p[3] = keyValue;
    p[4] = lowPct;
    p[5] = highPct;
    p[6] = adaptUpTauS;
    p[7] = adaptDownTauS;
    p[8] = dtS;
    p[9] = minExposure;
    p[10] = maxExposure;
    p[11] = defaultExposure;
    p[12] = width;
    p[13] = height;
    p[14] = stride;
    p[15] = this.#needsReset ? 1 : 0;
    p[16] = starExclusionCos;
    p[17] = starRadianceCutoff;
    p[18] = 1 / width;
    p[19] = 1 / height;

    const w = this.#paramsWritten;
    let dirty = false;
    for (let i = 0; i < EXPOSURE_PARAMS_FLOATS; i++) {
      if (w[i] !== p[i]) {
        dirty = true;
        break;
      }
    }
    if (dirty) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        p.buffer,
        p.byteOffset,
        EXPOSURE_PARAMS_BYTES,
      );
      for (let i = 0; i < EXPOSURE_PARAMS_FLOATS; i++) w[i] = p[i] as number;
      this.#lastUploadedBytes = EXPOSURE_PARAMS_BYTES;
    } else {
      this.#lastUploadedBytes = 0;
    }

    let cached = this.#histBindGroups.get(opts.sceneView);
    if (!cached || cached.frame !== opts.frameUniforms) {
      cached = {
        frame: opts.frameUniforms,
        group: this.#device.createBindGroup({
          label: 'post.exposure.histogram',
          layout: this.#histLayout,
          entries: [
            { binding: 0, resource: { buffer: opts.frameUniforms } },
            { binding: 1, resource: { buffer: this.#paramsBuffer } },
            { binding: 2, resource: opts.sceneView },
            { binding: 3, resource: { buffer: this.histogramBuffer } },
          ],
        }),
      };
      this.#histBindGroups.set(opts.sceneView, cached);
    }
    this.#histBindGroup = cached.group;
    this.#needsReset = false;

    const sampleW = Math.ceil(width / stride);
    const sampleH = Math.ceil(height / stride);
    this.#wgX = Math.ceil(sampleW / HISTOGRAM_WORKGROUP_X);
    this.#wgY = Math.ceil(sampleH / HISTOGRAM_WORKGROUP_Y);
  }

  /** Dispatches only histogram accumulation (`csHistogram`) inside an open `GPUComputePassEncoder`. */
  encodeHistogramIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#histBindGroup) return;
    pass.setPipeline(this.#histPipeline);
    pass.setBindGroup(0, this.#histBindGroup);
    pass.dispatchWorkgroups(this.#wgX, this.#wgY, 1);
  }

  /** Dispatches only 64-bin percentile reduction & adaptation (`csReduce`) inside an open compute pass. */
  encodeReduceIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#histBindGroup) return;
    pass.setPipeline(this.#reducePipeline);
    pass.setBindGroup(0, this.#reduceBindGroup);
    pass.dispatchWorkgroups(1, 1, 1);
  }

  /** Dispatches histogram accumulation + reduction inside an open `GPUComputePassEncoder`. */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    this.encodeHistogramIntoPass(pass);
    this.encodeReduceIntoPass(pass);
  }

  /** Encodes histogram build + reduction into one compute pass. Allocates nothing after warm-up. */
  encode(encoder: GPUCommandEncoder, opts: ExposureEncodeOptions): void {
    if (this.#destroyed) return;
    this.prepare(opts);
    const pass = encoder.beginComputePass(this.#histPassDesc);
    try {
      this.encodeIntoPass(pass);
    } finally {
      pass.end();
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#paramsWritten.fill(Number.NaN);
    this.#lastUploadedBytes = 0;
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.histogramBuffer);
    safeDestroy(this.histogramSnapshotBuffer);
    safeDestroy(this.stateBuffer);
    this.#histBindGroups = new WeakMap();
    this.#histBindGroup = null;
  }
}
