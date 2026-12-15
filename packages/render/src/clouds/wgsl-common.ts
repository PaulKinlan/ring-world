// Shared cloud WGSL snippets and deterministic TypeScript weather/arch mirror
// (docs/tasks/render-clouds.md). Kept free of array-by-value parameters and WGSL reserved
// struct field names (tools/check/src/wgsl.ts).
//
// Weather coordinates wrap modulo WEATHER_PERIOD_M (224 km, an integer multiple of every
// octave cell width) in float64 on CPU before upload so clouds neither quantize nor swim
// across floating-origin rebases on great rings (R = 9.6e11 m).
import {
  CLOUD_COVERAGE_REACH,
  CLOUD_HISTORY_DEPTH_SLACK_M,
  CLOUD_HISTORY_DEPTH_TOLERANCE,
  CLOUD_LIGHT_STEP_GROWTH,
  CLOUD_LIGHT_STEP_M,
  CLOUD_MAX_DISTANCE_M,
  CLOUD_MS_ECCENTRICITY,
  CLOUD_MS_ENERGY,
  CLOUD_MS_EXTINCTION,
  CLOUD_MS_OCTAVES,
  CLOUD_PHASE_BACK_G,
  CLOUD_PHASE_BACK_SHARE,
  CLOUD_PHASE_FORWARD_G,
  CLOUD_POWDER_M,
  CLOUD_SHADOW_MIN_SUN_Z,
  CLOUD_SHADOW_SAMPLES,
  CLOUD_SIGMA_PER_M,
  clamp01,
  smoothstep,
} from './model.ts';

/** Repeat period (metres) of the stand-in 2D weather function along both +s and +u. */
export const WEATHER_PERIOD_M = 224_000;
/** Horizontal repeat period (metres) of the 128^3 shape noise tile (4 base cycles -> 2.2 km billows). */
export const SHAPE_PERIOD_M = 8_800;
/** Repeat period (metres) of the 32^3 detail noise tile (4 base cycles -> 275 m edge erosion). */
export const DETAIL_PERIOD_M = 1_100;
/** Default stand-in horizontal wind velocity (m/s along +s, +u) when frame.wind is still. */
export const DEFAULT_WIND_MPS: readonly [number, number] = [10, 3];
/** Default weather map side span around the camera (metres; exceeds 2 * CLOUD_MAX_DISTANCE_M). */
export const WEATHER_EXTENT_M = 160_000;
/** Contrast ramp width mapping raw periodic FBM weather values to local coverage 0..1. */
export const WEATHER_RAMP_WIDTH = 0.32;

/** Output of the deterministic stand-in weather field at one point on the ring floor. */
export interface WeatherSample {
  /** Local cloud coverage in [0, 1]. */
  coverage: number;
  /** Cloud type / height-scale factor in [0, 1] (0 = flatter cumulus humilis, 1 = taller congestus). */
  cloudType: number;
  /** Regional density multiplier in [0.75, 1.0]. */
  densityScale: number;
}

/** Output of the low-detail cloud evaluator for the distant ring arch. */
export interface ArchCloudSample {
  /** Effective opaque cover fraction in [0, 1] suitable for blending over arch terrain albedo. */
  cover: number;
  /** Linear cloud radiance / colour tinted by direct star illumination and gentle blue sky fill. */
  color: [number, number, number];
}

/** Float64 Euclidean remainder in `[0, period)` for safe wrapping of great-ring coordinates. */
export function wrapPeriod(valueM: number, periodM: number): number {
  if (!Number.isFinite(valueM) || !Number.isFinite(periodM) || periodM <= 0) return 0;
  const r = valueM % periodM;
  if (r < 0) {
    const wrapped = r + periodM;
    return wrapped >= periodM ? 0 : wrapped;
  }
  return r === 0 ? 0 : r;
}

/** Derives a compact 32-bit unsigned weather seed from a RingSpec bigint seed. */
export function weatherSeedFromRing(seed: bigint): number {
  const mixed = (seed ^ (seed >> 32n)) & 0xffff_ffffn;
  return Number(mixed) >>> 0;
}

function hash2u(x: number, y: number, seed: number): number {
  let h =
    (Math.imul(x, 374_761_393) + Math.imul(y, 668_265_263) + Math.imul(seed, 2_147_483_647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0x00ff_ffff) / 16_777_216;
}

function periodicValue2(u: number, v: number, period: number, seed: number): number {
  const gx = wrapPeriod(u * period, period);
  const gy = wrapPeriod(v * period, period);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = x0 + 1 >= period ? 0 : x0 + 1;
  const y1 = y0 + 1 >= period ? 0 : y0 + 1;
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2u(x0, y0, seed);
  const n10 = hash2u(x1, y0, seed);
  const n01 = hash2u(x0, y1, seed);
  const n11 = hash2u(x1, y1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function periodicFbm2(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  let s = seed >>> 0;
  for (let i = 0; i < octaves; i++) {
    sum += periodicValue2(u, v, period, s) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
    s = (s + 1013) >>> 0;
  }
  return sum / norm;
}

/**
 * Maps a raw `[0, 1]` weather noise value and base coverage dial `[0, 1]` to local coverage.
 * Guaranteed 0 at `baseCoverage = 0`, 1 at `baseCoverage = 1`, and monotonically non-decreasing
 * in both arguments everywhere.
 */
export function remapWeatherCoverage(baseCoverage: number, field01: number): number {
  const c = clamp01(baseCoverage);
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return clamp01((field01 - (1 - c)) / WEATHER_RAMP_WIDTH + c);
}

/**
 * Stand-in 2D weather function (until `weatherAt`, design 23). Exact TypeScript mirror of
 * `evalWeatherField` in `WEATHER_FIELD_WGSL`.
 */
export function weatherAtStandIn(
  worldSM: number,
  worldUM: number,
  windOffsetSM: number,
  windOffsetUM: number,
  baseCoverage: number,
  seed: number,
): WeatherSample {
  const u = wrapPeriod(worldSM + windOffsetSM, WEATHER_PERIOD_M) / WEATHER_PERIOD_M;
  const v = wrapPeriod(worldUM + windOffsetUM, WEATHER_PERIOD_M) / WEATHER_PERIOD_M;
  // Macro weather bands (14 km = 224 km / 16) + cumulus field breakup (3.5 km = 224 km / 64).
  const macro = periodicFbm2(u + 0.125, v + 0.3125, 16, 4, seed);
  const meso = periodicFbm2(u, v, 64, 3, (seed + 7919) >>> 0);
  const field = macro * 0.7 + meso * 0.3;
  const coverage = remapWeatherCoverage(baseCoverage, field);
  const rawType = periodicFbm2(u + 0.43, v + 0.19, 8, 3, (seed + 15_485) >>> 0);
  const cloudType = clamp01(smoothstep(0.28, 0.74, rawType));
  const densityScale = 0.75 + 0.25 * clamp01(smoothstep(0.32, 0.72, macro));
  return { coverage, cloudType, densityScale };
}

/**
 * Low-detail cloud colour and cover for the distant ring arch from the exact same stand-in
 * weather function used by the volumetric march and cloud shadow map. Exact TypeScript mirror
 * of `evalArchCloud` in `ARCH_CLOUD_WGSL`.
 */
export function archCloudAt(
  worldSM: number,
  worldUM: number,
  windOffsetSM: number,
  windOffsetUM: number,
  baseCoverage: number,
  densityDial: number,
  seed: number,
  sunDotUp: number,
  sunVisible: number,
  starColor: readonly [number, number, number],
  skyTint: readonly [number, number, number],
): ArchCloudSample {
  const w = weatherAtStandIn(worldSM, worldUM, windOffsetSM, windOffsetUM, baseCoverage, seed);
  const safeDensity = Number.isFinite(densityDial) ? Math.min(Math.max(densityDial, 0), 1.5) : 0;
  const cover = clamp01(smoothstep(0.18, 0.88, w.coverage) * safeDensity * 0.88);
  const lit = clamp01(sunDotUp) * clamp01(sunVisible);
  const bright = 0.68 + 0.32 * w.cloudType;
  const amb = 0.08 + 0.14 * clamp01(sunDotUp * 0.5 + 0.5) * (0.25 + 0.75 * clamp01(sunVisible));
  const night = 0.008;
  const s0 = Number.isFinite(starColor[0]) ? Math.max(0, starColor[0]) : 0;
  const s1 = Number.isFinite(starColor[1]) ? Math.max(0, starColor[1]) : 0;
  const s2 = Number.isFinite(starColor[2]) ? Math.max(0, starColor[2]) : 0;
  const k0 = Number.isFinite(skyTint[0]) ? Math.max(0, skyTint[0]) : 0;
  const k1 = Number.isFinite(skyTint[1]) ? Math.max(0, skyTint[1]) : 0;
  const k2 = Number.isFinite(skyTint[2]) ? Math.max(0, skyTint[2]) : 0;
  return {
    cover,
    color: [
      s0 * lit * bright * 0.95 + k0 * (amb + night),
      s1 * lit * bright * 0.95 + k1 * (amb + night),
      s2 * lit * bright * 0.95 + k2 * (amb + night),
    ],
  };
}

const CLIMATE_TAU = Math.PI * 2;

/**
 * Opt-in terrain/climate-modulated 2D weather sampler (#6495) extending `weatherAtStandIn` with
 * periodic non-axis-aligned domain warp (breaking 14 km band regularity across flight) and
 * bounded moisture/ridge wisp bias. Neutral biases match `weatherAtStandIn` identically.
 */
export function weatherAtClimate(
  worldSM: number,
  worldUM: number,
  windOffsetSM: number,
  windOffsetUM: number,
  baseCoverage: number,
  seed: number,
  moistureBias: number,
  ridgeAridBias: number,
  streakAlongS: number,
): WeatherSample {
  const c = clamp01(baseCoverage);
  if (c <= 0) {
    return { coverage: 0, cloudType: 0, densityScale: 0.75 };
  }
  const moist = Number.isFinite(moistureBias) ? Math.min(Math.max(moistureBias, -1), 1) : 0;
  const arid = Number.isFinite(ridgeAridBias) ? clamp01(ridgeAridBias) : 0;
  const streak = Number.isFinite(streakAlongS) ? clamp01(streakAlongS) : 0;
  if (moist === 0 && arid === 0 && streak === 0) {
    return weatherAtStandIn(worldSM, worldUM, windOffsetSM, windOffsetUM, c, seed);
  }
  if (c >= 1) {
    const base = weatherAtStandIn(worldSM, worldUM, windOffsetSM, windOffsetUM, 1, seed);
    return {
      coverage: 1,
      cloudType: clamp01(base.cloudType * (1 - 0.35 * arid) + 0.12 * moist),
      densityScale: Math.min(1, Math.max(0.55, base.densityScale - 0.16 * arid + 0.08 * moist)),
    };
  }
  const u = wrapPeriod(worldSM + windOffsetSM, WEATHER_PERIOD_M) / WEATHER_PERIOD_M;
  const v = wrapPeriod(worldUM + windOffsetUM, WEATHER_PERIOD_M) / WEATHER_PERIOD_M;
  const warpAmp = 0.026 * Math.min(1, Math.max(Math.abs(moist), arid) + streak * 0.5);
  const du = warpAmp * Math.sin(CLIMATE_TAU * (3 * u - 2 * v));
  const dv = warpAmp * Math.cos(CLIMATE_TAU * (5 * v + 2 * u));
  const macro = periodicFbm2(u + 0.125 + du, v + 0.3125 + dv, 16, 4, seed);
  const meso = periodicFbm2(u - 0.5 * dv, v + 0.5 * du, 64, 3, (seed + 7919) >>> 0);
  const wisp = periodicFbm2(u + 0.25, v + dv * (1 + streak), 32, 3, (seed + 12_347) >>> 0);
  const wispWeight = 0.12 * Math.max(arid, streak);
  const field =
    macro * (0.7 - wispWeight * 0.5) + meso * (0.3 - wispWeight * 0.5) + wisp * wispWeight;
  const biasedCov = clamp01(c + 0.08 * moist - 0.1 * arid);
  const coverage = c <= 0 ? 0 : remapWeatherCoverage(biasedCov, field);
  const rawType = periodicFbm2(
    u + 0.43 + du * 0.5,
    v + 0.19 + dv * 0.5,
    8,
    3,
    (seed + 15_485) >>> 0,
  );
  const cloudType = clamp01(smoothstep(0.28, 0.74, rawType) * (1 - 0.38 * arid) + 0.14 * moist);
  const densityScale = Math.min(
    1,
    Math.max(
      0.55,
      0.75 + 0.25 * clamp01(smoothstep(0.32, 0.72, macro)) + 0.08 * moist - 0.16 * arid,
    ),
  );
  return { coverage, cloudType, densityScale };
}

/**
 * Periodic stand-in 2D weather WGSL function matching `weatherAtStandIn` line for line.
 * Returns `vec3<f32>(coverage, cloudType, densityScale)`.
 */
export const WEATHER_FIELD_WGSL = /* wgsl */ `
const CLOUD_WEATHER_PERIOD_M: f32 = ${WEATHER_PERIOD_M}.0;
const CLOUD_WEATHER_RAMP_WIDTH: f32 = ${WEATHER_RAMP_WIDTH};

fn cloudHash2u(x: u32, y: u32, seed: u32) -> f32 {
  var h: u32 = x * 374761393u + y * 668265263u + seed * 2147483647u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn cloudPeriodicValue2(uv: vec2<f32>, period: u32, seed: u32) -> f32 {
  let pf = f32(period);
  let g = fract(uv) * pf;
  let i0 = vec2<u32>(floor(g)) % vec2<u32>(period);
  let i1 = (i0 + vec2<u32>(1u)) % vec2<u32>(period);
  let f = fract(g);
  let s = f * f * (3.0 - 2.0 * f);
  let n00 = cloudHash2u(i0.x, i0.y, seed);
  let n10 = cloudHash2u(i1.x, i0.y, seed);
  let n01 = cloudHash2u(i0.x, i1.y, seed);
  let n11 = cloudHash2u(i1.x, i1.y, seed);
  return mix(mix(n00, n10, s.x), mix(n01, n11, s.x), s.y);
}

fn cloudPeriodicFbm2(uv: vec2<f32>, basePeriod: u32, octaves: u32, seed: u32) -> f32 {
  var sum: f32 = 0.0;
  var amp: f32 = 0.5;
  var norm: f32 = 0.0;
  var period: u32 = basePeriod;
  var s: u32 = seed;
  for (var i: u32 = 0u; i < octaves; i = i + 1u) {
    sum = sum + cloudPeriodicValue2(uv, period, s) * amp;
    norm = norm + amp;
    amp = amp * 0.5;
    period = period * 2u;
    s = s + 1013u;
  }
  return sum / norm;
}

fn cloudRemapWeatherCoverage(baseCoverage: f32, field01: f32) -> f32 {
  let c = clamp(baseCoverage, 0.0, 1.0);
  if (c <= 0.0) {
    return 0.0;
  }
  if (c >= 1.0) {
    return 1.0;
  }
  return clamp((field01 - (1.0 - c)) / CLOUD_WEATHER_RAMP_WIDTH + c, 0.0, 1.0);
}

// Evaluates the stand-in 2D weather function at wrapped unit coordinates uv in [0, 1)^2
// corresponding to (worldS + windS, worldU + windU) / CLOUD_WEATHER_PERIOD_M.
fn evalWeatherField(uv: vec2<f32>, baseCoverage: f32, seed: u32) -> vec3<f32> {
  let macroVal = cloudPeriodicFbm2(uv + vec2<f32>(0.125, 0.3125), 16u, 4u, seed);
  let mesoVal = cloudPeriodicFbm2(uv, 64u, 3u, seed + 7919u);
  let field = macroVal * 0.7 + mesoVal * 0.3;
  let cov = cloudRemapWeatherCoverage(baseCoverage, field);
  let rawType = cloudPeriodicFbm2(uv + vec2<f32>(0.43, 0.19), 8u, 3u, seed + 15485u);
  let cloudType = clamp(smoothstep(0.28, 0.74, rawType), 0.0, 1.0);
  let densityScale = 0.75 + 0.25 * clamp(smoothstep(0.32, 0.72, macroVal), 0.0, 1.0);
  return vec3<f32>(cov, cloudType, densityScale);
}

const CLOUD_WEATHER_TAU: f32 = 6.283185307179586;

// Opt-in climate-modulated weather helper matching weatherAtClimate cleanly.
fn evalClimateWeatherField(
  uv: vec2<f32>,
  baseCoverage: f32,
  seed: u32,
  moistureBias: f32,
  ridgeAridBias: f32,
  streakAlongS: f32,
) -> vec3<f32> {
  let c = clamp(baseCoverage, 0.0, 1.0);
  if (c <= 0.0) {
    return vec3<f32>(0.0, 0.0, 0.75);
  }
  let moist = clamp(moistureBias, -1.0, 1.0);
  let arid = clamp(ridgeAridBias, 0.0, 1.0);
  let streak = clamp(streakAlongS, 0.0, 1.0);
  if (moist == 0.0 && arid == 0.0 && streak == 0.0) {
    return evalWeatherField(uv, c, seed);
  }
  let warpAmp = 0.026 * min(1.0, max(abs(moist), arid) + streak * 0.5);
  let du = warpAmp * sin(CLOUD_WEATHER_TAU * (3.0 * uv.x - 2.0 * uv.y));
  let dv = warpAmp * cos(CLOUD_WEATHER_TAU * (5.0 * uv.y + 2.0 * uv.x));
  let macroVal = cloudPeriodicFbm2(uv + vec2<f32>(0.125 + du, 0.3125 + dv), 16u, 4u, seed);
  let mesoVal = cloudPeriodicFbm2(uv + vec2<f32>(-0.5 * dv, 0.5 * du), 64u, 3u, seed + 7919u);
  let wispVal = cloudPeriodicFbm2(uv + vec2<f32>(0.25, dv * (1.0 + streak)), 32u, 3u, seed + 12347u);
  let wispW = 0.12 * max(arid, streak);
  let field = macroVal * (0.7 - wispW * 0.5) + mesoVal * (0.3 - wispW * 0.5) + wispVal * wispW;
  let cov = select(cloudRemapWeatherCoverage(clamp(c + 0.08 * moist - 0.1 * arid, 0.0, 1.0), field), 1.0, c >= 1.0);
  let rawType = cloudPeriodicFbm2(uv + vec2<f32>(0.43 + du * 0.5, 0.19 + dv * 0.5), 8u, 3u, seed + 15485u);
  let cloudType = clamp(smoothstep(0.28, 0.74, rawType) * (1.0 - 0.38 * arid) + 0.14 * moist, 0.0, 1.0);
  let densityScale = clamp(0.75 + 0.25 * clamp(smoothstep(0.32, 0.72, macroVal), 0.0, 1.0) + 0.08 * moist - 0.16 * arid, 0.55, 1.0);
  return vec3<f32>(cov, cloudType, densityScale);
}
`;

/**
 * Low-detail arch cloud WGSL helper reusing `WEATHER_FIELD_WGSL` so macro cloud bands painted
 * onto the distant overhead arch match the local volumetric cloud layer.
 */
export const ARCH_CLOUD_WGSL = /* wgsl */ `
${WEATHER_FIELD_WGSL}

struct ArchCloudSample {
  cover: f32,
  color: vec3<f32>,
};

fn evalArchCloud(
  weatherUv: vec2<f32>,
  baseCoverage: f32,
  densityDial: f32,
  seed: u32,
  sunDotUp: f32,
  sunVisible: f32,
  starColor: vec3<f32>,
  skyTint: vec3<f32>,
) -> ArchCloudSample {
  let w = evalWeatherField(weatherUv, baseCoverage, seed);
  let cover = clamp(smoothstep(0.18, 0.88, w.x) * clamp(densityDial, 0.0, 1.5) * 0.88, 0.0, 1.0);
  let lit = clamp(sunDotUp, 0.0, 1.0) * clamp(sunVisible, 0.0, 1.0);
  let bright = 0.68 + 0.32 * w.y;
  let amb = 0.08 + 0.14 * clamp(sunDotUp * 0.5 + 0.5, 0.0, 1.0) * (0.25 + 0.75 * clamp(sunVisible, 0.0, 1.0));
  let col = starColor * (lit * bright * 0.95) + skyTint * (amb + 0.008);
  return ArchCloudSample(cover, col);
}
`;

/**
 * Core volumetric cloud maths in WGSL mirroring `packages/render/src/clouds/model.ts`.
 * Uses exact cylindrical ring-shell intersections with float64-supplied `cBaseOverR` and
 * `cTopOverR` so great rings (R = 9.6e11 m) never suffer catastrophic cancellation.
 */
export const CLOUD_MATH_WGSL = /* wgsl */ `
const CLOUD_PI: f32 = 3.141592653589793;
const CLOUD_SIGMA_PER_M: f32 = ${CLOUD_SIGMA_PER_M};
const CLOUD_MAX_DISTANCE_M: f32 = ${CLOUD_MAX_DISTANCE_M}.0;
const CLOUD_POWDER_M: f32 = ${CLOUD_POWDER_M}.0;
const CLOUD_LIGHT_STEP_M: f32 = ${CLOUD_LIGHT_STEP_M}.0;
const CLOUD_LIGHT_STEP_GROWTH: f32 = ${CLOUD_LIGHT_STEP_GROWTH};
const CLOUD_MS_OCTAVES: u32 = ${CLOUD_MS_OCTAVES}u;
const CLOUD_MS_ENERGY: f32 = ${CLOUD_MS_ENERGY};
const CLOUD_MS_EXTINCTION: f32 = ${CLOUD_MS_EXTINCTION};
const CLOUD_MS_ECCENTRICITY: f32 = ${CLOUD_MS_ECCENTRICITY};
const CLOUD_PHASE_FORWARD_G: f32 = ${CLOUD_PHASE_FORWARD_G};
const CLOUD_PHASE_BACK_G: f32 = ${CLOUD_PHASE_BACK_G};
const CLOUD_PHASE_BACK_SHARE: f32 = ${CLOUD_PHASE_BACK_SHARE};
const CLOUD_COVERAGE_REACH: f32 = ${CLOUD_COVERAGE_REACH};
const CLOUD_SHADOW_SAMPLES: u32 = ${CLOUD_SHADOW_SAMPLES}u;
const CLOUD_SHADOW_MIN_SUN_Z: f32 = ${CLOUD_SHADOW_MIN_SUN_Z};
const CLOUD_HISTORY_DEPTH_TOLERANCE: f32 = ${CLOUD_HISTORY_DEPTH_TOLERANCE};
const CLOUD_HISTORY_DEPTH_SLACK_M: f32 = ${CLOUD_HISTORY_DEPTH_SLACK_M}.0;
const CLOUD_SHAPE_INV_PERIOD: f32 = ${1 / SHAPE_PERIOD_M};
const CLOUD_DETAIL_INV_PERIOD: f32 = ${1 / DETAIL_PERIOD_M};

fn cloudCoverageRemap(shapeVal: f32, coverage: f32) -> f32 {
  let threshold = 1.0 - clamp(coverage, 0.0, 1.0) * CLOUD_COVERAGE_REACH;
  if (threshold >= 1.0) {
    return 0.0;
  }
  return clamp((shapeVal - threshold) / (1.0 - threshold), 0.0, 1.0);
}

fn cloudHeightProfile(hf: f32, coverage: f32) -> f32 {
  if (hf <= 0.0 || hf >= 1.0) {
    return 0.0;
  }
  let rise = smoothstep(0.0, 0.12, hf);
  let fall = 1.0 - smoothstep(0.35, 1.0, hf * (0.6 + 0.4 * clamp(coverage, 0.0, 1.0)));
  return rise * fall;
}

fn cloudErode(density: f32, detail: f32, hf: f32) -> f32 {
  let threshold = detail * 0.35 * (1.0 - hf * 0.5);
  if (threshold >= 1.0) {
    return 0.0;
  }
  return clamp((density - threshold) / (1.0 - threshold), 0.0, 1.0);
}

fn cloudHeightAboveFloor(px: f32, pz: f32, h0: f32, R: f32) -> f32 {
  let a = R - h0 - pz;
  let denom = max(sqrt(px * px + a * a) + a, 1e-6);
  return h0 + pz - (px * px) / denom;
}

// Returns vec3(hitFlag, t0, t1) where ray is strictly above the shell constant cOverR.
fn cloudAboveLevel(dx: f32, dz: f32, cOverR: f32, rc: f32, h0Above: bool, R: f32) -> vec3<f32> {
  let a = dx * dx + dz * dz;
  if (a < 1e-12) {
    if (h0Above) {
      return vec3<f32>(1.0, 0.0, 1e30);
    }
    return vec3<f32>(0.0, 0.0, 0.0);
  }
  let b = rc * dz;
  let disc = b * b - a * cOverR;
  if (disc <= 0.0) {
    return vec3<f32>(0.0, 0.0, 0.0);
  }
  let sd = sqrt(disc);
  let q = select(b - sd, b + sd, b >= 0.0);
  let r0 = (q / a) * R;
  let hasQ = abs(q) > 1e-12;
  let safeQ = select(1.0, q, hasQ);
  let r1 = select(0.0, (cOverR / safeQ) * R, hasQ);
  let lo = min(r0, r1);
  let hi = max(r0, r1);
  if (hi <= 0.0) {
    return vec3<f32>(0.0, 0.0, 0.0);
  }
  return vec3<f32>(1.0, max(lo, 0.0), hi);
}

// Returns vec2(t0, t1); empty when t1 <= t0.
fn cloudShellSegment(
  dx: f32,
  dz: f32,
  h0: f32,
  baseM: f32,
  topM: f32,
  cBaseOverR: f32,
  cTopOverR: f32,
  rc: f32,
  R: f32,
  limitM: f32,
) -> vec2<f32> {
  let overBase = cloudAboveLevel(dx, dz, cBaseOverR, rc, h0 > baseM, R);
  if (overBase.x < 0.5) {
    return vec2<f32>(0.0, 0.0);
  }
  let overTop = cloudAboveLevel(dx, dz, cTopOverR, rc, h0 > topM, R);
  var t0 = overBase.y;
  var t1 = overBase.z;
  if (overTop.x > 0.5) {
    if (overTop.y > t0) {
      t1 = overTop.y;
    } else {
      t0 = overTop.z;
    }
  }
  t1 = min(t1, limitM);
  return vec2<f32>(t0, t1);
}

fn cloudHistoryValid(prevUv: vec2<f32>, marchEndNowM: f32, marchEndPrevM: f32) -> bool {
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    return false;
  }
  let tol = max(CLOUD_HISTORY_DEPTH_TOLERANCE * marchEndNowM, CLOUD_HISTORY_DEPTH_SLACK_M);
  return abs(marchEndNowM - marchEndPrevM) <= tol;
}

fn cloudHenyeyGreenstein(mu: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * mu, 1e-4);
  return (1.0 - g2) / (4.0 * CLOUD_PI * denom * sqrt(denom));
}

fn cloudStarLightEnergy(opticalDepthToStar: f32, mu: f32) -> f32 {
  var energy: f32 = 0.0;
  var a: f32 = 1.0;
  var b: f32 = 1.0;
  var c: f32 = 1.0;
  for (var o: u32 = 0u; o < CLOUD_MS_OCTAVES; o = o + 1u) {
    let fwd = cloudHenyeyGreenstein(mu * c, CLOUD_PHASE_FORWARD_G);
    let back = cloudHenyeyGreenstein(mu * c, CLOUD_PHASE_BACK_G);
    let phase = mix(fwd, back, CLOUD_PHASE_BACK_SHARE);
    energy = energy + a * phase * exp(-CLOUD_SIGMA_PER_M * opticalDepthToStar * b);
    a = a * CLOUD_MS_ENERGY;
    b = b * CLOUD_MS_EXTINCTION;
    c = c * CLOUD_MS_ECCENTRICITY;
  }
  return energy;
}
`;
