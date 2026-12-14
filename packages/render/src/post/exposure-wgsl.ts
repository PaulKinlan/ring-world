// WGSL shader assembly for 64-bin luminance histogram and percentile reduction (`ExposureStage`).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { composeWgsl } from '../wgsl/compose.ts';
import exposureHistogramBodyWgsl from './exposure.wgsl?raw';

const HISTOGRAM_BINS_WGSL = 64;

/** Composed WGSL module for the histogram accumulation compute pass. */
export const EXPOSURE_HISTOGRAM_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, exposureHistogramBodyWgsl);

const EXPOSURE_REDUCE_HEADER_WGSL = /* wgsl */ `
const HISTOGRAM_BINS: u32 = ${HISTOGRAM_BINS_WGSL}u;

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
