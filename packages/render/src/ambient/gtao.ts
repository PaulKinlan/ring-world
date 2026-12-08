// Pure TypeScript constants and reference mirrors for half-resolution Ground-Truth Ambient
// Occlusion (Jimenez et al. 2016), temporal variance clamping, and ambient-only lighting hooks.

export interface GtaoConfig {
  /** World-space occlusion sampling radius, metres (keeps crevices tight and prevents trunk halos). */
  radiusM: number;
  /** Fraction of `radiusM` where distance attenuation begins ramping smoothly down to 0. */
  falloffStartRatio: number;
  /** Maximum screen-space radius at half resolution, pixels (bounds texture-cache stride). */
  maxScreenRadiusPx: number;
  /** Horizon slice count per half-resolution pixel (rotated across frames via temporal index). */
  slices: number;
  /** Ray-march steps per half-slice side (total depth taps = `slices * stepsPerSide * 2`). */
  stepsPerSide: number;
  /** Angular elevation bias (rad) suppressing float32 / rgba8unorm normal self-occlusion on flat planes. */
  horizonBiasRad: number;
  /** Distance (m) where screen-space GTAO begins fading cleanly to 1.0 (macro horizon AO remains). */
  fadeStartM: number;
  /** Distance (m) where screen-space GTAO reaches 1.0 (no distant noise on mountains/horizon). */
  fadeEndM: number;
  /** Exponential moving average weight for the newly filtered current frame (`0..1`). */
  temporalAlpha: number;
  /** Variance clipping half-width (in standard deviations) for temporal ghost rejection. */
  varianceGamma: number;
  /** Final occlusion intensity exponent (`1.0` = physically normalized Jimenez integral). */
  power: number;
}

export const DEFAULT_GTAO_CONFIG: Readonly<GtaoConfig> = Object.freeze({
  radiusM: 2.6,
  falloffStartRatio: 0.25,
  maxScreenRadiusPx: 32,
  slices: 1,
  stepsPerSide: 4,
  horizonBiasRad: 0.025,
  fadeStartM: 120,
  fadeEndM: 220,
  temporalAlpha: 0.14,
  varianceGamma: 1.25,
  power: 1.0,
});

const HALF_PI = Math.PI * 0.5;

function integrateHalfArc(h: number, n: number): number {
  return 0.25 * (-Math.cos(2 * h - n) + Math.cos(n) + 2 * h * Math.sin(n));
}

/**
 * Normalized Jimenez (2016) projected-normal slice visibility in `[0, 1]`. Dividing by the
 * exact unoccluded integral `cos(n) + n * sin(n)` keeps every discrete slice identically `1.0`
 * across flat planes of arbitrary grazing tilt.
 */
export function gtaoIntegrateSlice(rawH1: number, rawH2: number, rawN: number): number {
  const limit = HALF_PI - 1e-4;
  const n = Math.max(-limit, Math.min(limit, rawN));
  const h1 = Math.min(0, n + Math.max(rawH1 - n, -HALF_PI));
  const h2 = Math.max(0, n + Math.min(rawH2 - n, HALF_PI));
  const maxVis = Math.cos(n) + n * Math.sin(n);
  if (maxVis <= 1e-6) return 1;
  const vis = (integrateHalfArc(h1, n) + integrateHalfArc(h2, n)) / maxVis;
  return vis <= 0 ? 0 : Math.min(1, vis);
}

/** Smooth linear-squared distance attenuation reaching 0 at `radiusM` so silhouettes cast no halo. */
export function gtaoDistanceFalloff(
  distM: number,
  radiusM: number,
  falloffStartRatio = DEFAULT_GTAO_CONFIG.falloffStartRatio,
): number {
  if (radiusM <= 0 || distM >= radiusM) return 0;
  const start = radiusM * Math.max(0, Math.min(0.95, falloffStartRatio));
  if (distM <= start) return 1;
  const t = (distM - start) / (radiusM - start);
  const inv = 1 - t;
  return inv * inv;
}

/** Pure TypeScript mirror of `combineAmbientOcclusion` in `ambient-at.wgsl`. */
export function combineAmbientOcclusion(
  bakedHorizonAo: number,
  screenGtao: number,
  gtaoStrength: number,
): number {
  const baked = Math.max(0, Math.min(1, bakedHorizonAo));
  const s = Math.max(0, Math.min(1, gtaoStrength));
  if (s <= 0) return baked;
  const gtao = 1 - (1 - Math.max(0, Math.min(1, screenGtao))) * s;
  const prod = baked * gtao;
  const low = Math.min(baked, gtao);
  const combined = 0.5 * (prod + low);
  return combined <= 0 ? 0 : Math.min(1, combined);
}

/** Pure TypeScript mirror of `applyAmbientOcclusion` in `ambient-at.wgsl` (ambient scaled only). */
export function applyAmbientOcclusion(
  directRgb: readonly [number, number, number],
  ambientRgb: readonly [number, number, number],
  ao: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, ao));
  return [
    directRgb[0] + ambientRgb[0] * k,
    directRgb[1] + ambientRgb[1] * k,
    directRgb[2] + ambientRgb[2] * k,
  ];
}

/** Clamps reprojected history inside `[mean - gamma * sigma, mean + gamma * sigma]`. */
export function temporalVarianceClamp(
  historyAo: number,
  neighbourhood: readonly number[],
  gamma = DEFAULT_GTAO_CONFIG.varianceGamma,
): number {
  const n = neighbourhood.length;
  if (n === 0) return Math.max(0, Math.min(1, historyAo));
  let m1 = 0;
  let m2 = 0;
  for (let i = 0; i < n; i++) {
    const v = neighbourhood[i] ?? 1;
    m1 += v;
    m2 += v * v;
  }
  const mean = m1 / n;
  const variance = Math.max(0, m2 / n - mean * mean);
  const sigma = Math.sqrt(variance);
  const lo = Math.max(0, mean - gamma * sigma);
  const hi = Math.min(1, mean + gamma * sigma);
  return Math.max(lo, Math.min(hi, historyAo));
}
