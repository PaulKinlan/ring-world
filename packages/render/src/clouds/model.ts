// The cloud maths in TypeScript (docs/tasks/render-clouds.md). The shaders in this folder
// mirror these functions line for line, and the tests check them here, where they can be
// compared with brute force. Ported from demos/proof-of-look (`cloudDensity`,
// `marchClouds`, `cloudShadow`), with one change: the demo's layer is a flat slab, and
// on the ring the floor curves up, so the layer is a shell between two cylinders.
//
// Frame, as in every pass: the camera is at the origin, x is along +s, y is across the
// ring (+u), z is up, towards the axis. Distances are metres.

/** Extinction per metre of path at density 1. */
export const CLOUD_SIGMA_PER_M = 0.045;
/** The march stops here at eye level; density fades out over the last ~50% of it. */
export const CLOUD_MAX_DISTANCE_M = 70_000;
/** Altitude above which cloud horizon reach starts expanding for flying views (metres). */
export const CLOUD_FLY_ALT_START_M = 20;
/** Altitude at which cloud horizon reach achieves its full flying span (metres). */
export const CLOUD_FLY_ALT_FULL_M = 1_500;
/** Extended flying cloud march distance on Small/Great rings (metres, > 2x eye-level). */
export const CLOUD_FLY_MAX_DISTANCE_M = 150_000;
/** Maximum fraction of cylinder radius that the cloud top may occupy inside compact habitats. */
export const CLOUD_CYLINDER_MAX_TOP_FRAC = 0.5;
/** Quantization step for expanded 2D weather window so smooth climbs avoid per-frame re-bakes. */
export const CLOUD_WEATHER_EXTENT_STEP_M = 32_000;
/** Powder term: `1 - exp(-density * sigma * CLOUD_POWDER_M)`. */
export const CLOUD_POWDER_M = 220;
/** First step towards the star, and how much each next step grows. */
export const CLOUD_LIGHT_STEP_M = 40;
export const CLOUD_LIGHT_STEP_GROWTH = 1.9;
/** Multiple-scattering octaves: energy, extinction and phase eccentricity each shrink by these. */
export const CLOUD_MS_OCTAVES = 3;
export const CLOUD_MS_ENERGY = 0.55;
export const CLOUD_MS_EXTINCTION = 0.4;
export const CLOUD_MS_ECCENTRICITY = 0.6;
/** Two-lobe phase: forward and back eccentricity, and the share of the back lobe. */
export const CLOUD_PHASE_FORWARD_G = 0.75;
export const CLOUD_PHASE_BACK_G = -0.2;
export const CLOUD_PHASE_BACK_SHARE = 0.35;
/** How much of the threshold coverage removes: at coverage 1 the shape has to clear 0.1. */
export const CLOUD_COVERAGE_REACH = 0.9;
/**
 * Heights sampled through the layer for one texel of the shadow map. Measured on the test
 * volume of model.test.ts against a 2,048-step march: 8 samples are 7% to 23% out on
 * average, 16 are 2% to 3.5% out. Single rays that graze a cloud edge stay far out at any
 * affordable count, because density is cut off at a threshold there.
 */
export const CLOUD_SHADOW_SAMPLES = 16;
/** Below this sine of the star's elevation the shadow map is not used (shadows run off to the horizon). */
export const CLOUD_SHADOW_MIN_SUN_Z = 0.05;
/** History is kept when the two frames' march ends differ by less than this fraction, or this many metres. */
export const CLOUD_HISTORY_DEPTH_TOLERANCE = 0.1;
export const CLOUD_HISTORY_DEPTH_SLACK_M = 50;

/** One cloud layer: where it sits above the floor, and the two dials the weather sets. */
export interface CloudLayer {
  baseM: number;
  topM: number;
  /** 0 clear sky to 1 overcast. */
  coverage: number;
  /** Scales density; 1 is the designed look. */
  density: number;
}

/** A stand-in for the weather function until `weatherAt` exists (design 23). */
export const STAND_IN_LAYER: Readonly<CloudLayer> = {
  baseM: 1500,
  topM: 4000,
  coverage: 0.45,
  density: 1,
};

export function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.min(Math.max(x, 0), 1);
}

/** WGSL `smoothstep`, for `e0 < e1` only (the other order is indeterminate in WGSL). */
export function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

/**
 * Density 0..1 from a shape value 0..1 and the coverage: coverage lowers the threshold
 * the shape has to clear, and what clears it is stretched back to 0..1. Never falls when
 * either input rises.
 */
export function coverageRemap(shape: number, coverage: number): number {
  const threshold = 1 - clamp01(coverage) * CLOUD_COVERAGE_REACH;
  if (threshold >= 1) return 0;
  return clamp01((shape - threshold) / (1 - threshold));
}

/**
 * How full the layer is at a height fraction 0 (base) to 1 (top): a quick rise off a
 * flat base, then a fall towards the top that starts lower down when there is more cover
 * (as in the demo: heavy cover is flatter on top, light cover is cut off still billowing).
 */
export function heightProfile(heightFraction: number, coverage: number): number {
  if (heightFraction <= 0 || heightFraction >= 1) return 0;
  const rise = smoothstep(0, 0.12, heightFraction);
  const fall = 1 - smoothstep(0.35, 1, heightFraction * (0.6 + 0.4 * clamp01(coverage)));
  return rise * fall;
}

/** Wears the edges away with the detail noise; less so towards the top. */
export function erode(density: number, detail: number, heightFraction: number): number {
  const threshold = detail * 0.35 * (1 - heightFraction * 0.5);
  if (threshold >= 1) return 0;
  return clamp01((density - threshold) / (1 - threshold));
}

/** Density at one point, given the two noise values there. Mirrors `cloudDensity` in the shader. */
export function cloudDensity(
  layer: CloudLayer,
  heightM: number,
  shape: number,
  detail: number | null,
  localCoverage: number = layer.coverage,
): number {
  if (
    !Number.isFinite(heightM) ||
    !Number.isFinite(layer.baseM) ||
    !Number.isFinite(layer.topM) ||
    !(layer.topM > layer.baseM) ||
    !Number.isFinite(layer.density) ||
    layer.density <= 0
  ) {
    return 0;
  }
  const hf = (heightM - layer.baseM) / (layer.topM - layer.baseM);
  if (hf <= 0 || hf >= 1) return 0;
  let d = coverageRemap(shape * heightProfile(hf, localCoverage), localCoverage);
  if (d <= 0) return 0;
  if (detail !== null) d = erode(d, detail, hf);
  return d * layer.density;
}

/**
 * Height above the floor of a camera-relative point, for a camera at height `h0` on a
 * ring of radius `R`. Written so that it loses nothing on a great ring in 32-bit floats:
 * it never subtracts two numbers the size of `R`.
 */
export function heightAboveFloor(px: number, pz: number, h0: number, R: number): number {
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(pz) ||
    !Number.isFinite(h0) ||
    !Number.isFinite(R) ||
    R <= 0
  ) {
    return 0;
  }
  const a = R - h0 - pz;
  if (!Number.isFinite(a)) return 0;
  const hypot = Math.hypot(px, a);
  if (!Number.isFinite(hypot)) return Number.NEGATIVE_INFINITY;
  if (a <= 0) return R - hypot;
  const denom = hypot + a;
  if (!(denom > 0) || !Number.isFinite(denom)) return R - hypot;
  const drop = (px / denom) * px;
  return Number.isFinite(drop) ? h0 + pz - drop : R - hypot;
}

/** The constant the shader needs for one shell height, computed here in 64 bits: metres. */
export function shellConstantM(levelM: number, h0: number, R: number): number {
  if (!Number.isFinite(levelM) || !Number.isFinite(h0) || !Number.isFinite(R) || R <= 0) {
    return 0;
  }
  return (levelM - h0) * (2 - levelM / R - h0 / R);
}

/**
 * Where a ray is above a height `levelM`: [t0, t1] in metres along the ray, or null when
 * it never is. `dx`, `dz` are the unit direction's components along +s and up.
 */
export function aboveLevel(
  dx: number,
  dz: number,
  levelM: number,
  h0: number,
  R: number,
): [number, number] | null {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(levelM) ||
    !Number.isFinite(h0) ||
    !Number.isFinite(R) ||
    R <= 0
  ) {
    return null;
  }
  const norm = Math.hypot(dx, dz);
  if (!Number.isFinite(norm) || norm < 1e-6) {
    return h0 > levelM ? [0, Number.POSITIVE_INFINITY] : null;
  }
  const uz = dz / norm;
  const b = (1 - h0 / R) * uz;
  // c in units of R: positive when the camera is below the level.
  const c = shellConstantM(levelM, h0, R) / R;
  if (!Number.isFinite(b) || !Number.isFinite(c)) return null;
  const disc = b * b - c;
  if (!Number.isFinite(disc) || disc <= 0) return null;
  const sd = Math.sqrt(disc);
  // The two roots of u^2 - 2 b u + c = 0 (u = norm * t / R), each from the form that does not cancel.
  const q = b >= 0 ? b + sd : b - sd;
  const scale = R / norm;
  const r0 = q * scale;
  const r1 = q !== 0 ? (c / q) * scale : 0;
  if (!Number.isFinite(r0) || !Number.isFinite(r1)) return null;
  const lo = Math.min(r0, r1);
  const hi = Math.max(r0, r1);
  if (hi <= 0) return null;
  return [Math.max(lo, 0), hi];
}

/**
 * The first stretch of a ray that lies inside the layer, in metres along the ray, cut at
 * `limitM`; null when there is none. A ray can enter the shell twice (up through it, and
 * down through it again far round a small ring): only the first is marched.
 */
export function shellSegment(
  dx: number,
  dz: number,
  layer: Pick<CloudLayer, 'baseM' | 'topM'>,
  h0: number,
  R: number,
  limitM: number,
): [number, number] | null {
  if (!Number.isFinite(limitM) || limitM <= 0) return null;
  const overBase = aboveLevel(dx, dz, layer.baseM, h0, R);
  if (!overBase) return null;
  const overTop = aboveLevel(dx, dz, layer.topM, h0, R);
  let t0 = overBase[0];
  let t1 = overBase[1];
  if (overTop) {
    if (overTop[0] > t0) {
      t1 = overTop[0];
    } else {
      t0 = overTop[1];
    }
  }
  t1 = Math.min(t1, limitM);
  return t1 > t0 ? [t0, t1] : null;
}

/** Density at a camera-relative point; already includes the layer's density dial. */
export type DensityField = (x: number, y: number, z: number) => number;

/** Optical depth along a ray from the origin, as the march sums it: midpoint steps offset by `jitter` 0..1. */
export function marchOpticalDepth(
  field: DensityField,
  dir: readonly [number, number, number],
  t0: number,
  t1: number,
  steps: number,
  jitter = 0.5,
  origin: readonly [number, number, number] = [0, 0, 0],
): number {
  const count = Number.isFinite(steps) ? Math.floor(steps) : 0;
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 > t0) || count <= 0) return 0;
  const safeJitter = Number.isFinite(jitter) ? clamp01(jitter) : 0.5;
  const dt = (t1 - t0) / count;
  let od = 0;
  for (let i = 0; i < count; i++) {
    const t = t0 + (i + safeJitter) * dt;
    od +=
      field(origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t) *
      CLOUD_SIGMA_PER_M *
      dt;
  }
  return od;
}

/**
 * Optical depth towards the star as one texel of the shadow map sums it. The texel stands
 * for the star's ray through the point (x, y) of the plane z = `refZ`; the layer is taken
 * as flat between `baseZ` and `topZ` across the map, and sampled at evenly spaced heights.
 */
export function shadowOpticalDepth(
  field: DensityField,
  x: number,
  y: number,
  refZ: number,
  baseZ: number,
  topZ: number,
  sun: readonly [number, number, number],
  samples: number = CLOUD_SHADOW_SAMPLES,
): number {
  const count = Number.isFinite(samples) ? Math.floor(samples) : 0;
  if (
    count <= 0 ||
    !Number.isFinite(sun[2]) ||
    sun[2] < CLOUD_SHADOW_MIN_SUN_Z ||
    !Number.isFinite(baseZ) ||
    !Number.isFinite(topZ) ||
    !(topZ > baseZ)
  ) {
    return 0;
  }
  const slant = (topZ - baseZ) / count / sun[2];
  let od = 0;
  for (let i = 0; i < count; i++) {
    const z = baseZ + ((i + 0.5) / count) * (topZ - baseZ);
    const t = (z - refZ) / sun[2];
    od += field(x + sun[0] * t, y + sun[1] * t, z) * CLOUD_SIGMA_PER_M * slant;
  }
  return od;
}

/**
 * The matrix that takes a camera-relative point to its texel of the shadow map (uv in
 * 0..1 in x and y): slide the point along the star's ray to the plane z = `refZ`, then
 * scale. Column-major, as WGSL `mat4x4<f32>` and the frame uniform `cloudShadow` want it.
 */
export function cloudShadowMatrix(
  sun: readonly [number, number, number],
  refZ: number,
  centreX: number,
  centreY: number,
  extentM: number,
  out: Float32Array = new Float32Array(16),
): Float32Array {
  out.fill(0);
  const safeExtent = Number.isFinite(extentM) && extentM > 0 ? extentM : 1;
  const k = 1 / safeExtent;
  const sx = Number.isFinite(sun[0]) ? sun[0] : 0;
  const sy = Number.isFinite(sun[1]) ? sun[1] : 0;
  const sz = Math.max(Number.isFinite(sun[2]) ? sun[2] : 1, CLOUD_SHADOW_MIN_SUN_Z);
  const safeRefZ = Number.isFinite(refZ) ? refZ : 0;
  const safeCx = Number.isFinite(centreX) ? centreX : 0;
  const safeCy = Number.isFinite(centreY) ? centreY : 0;
  const shearX = -sx / sz;
  const shearY = -sy / sz;
  // u = (x + shearX * (z - refZ) - centreX) / extent + 0.5, and the same for v with y.
  out[0] = k;
  out[5] = k;
  out[8] = shearX * k;
  out[9] = shearY * k;
  out[10] = 1;
  out[12] = (-shearX * safeRefZ - safeCx) * k + 0.5;
  out[13] = (-shearY * safeRefZ - safeCy) * k + 0.5;
  out[15] = 1;
  return out;
}

/** `m * (x, y, z, 1)` for a column-major 4x4. */
export function transformPoint(
  m: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
): [number, number, number, number] {
  const g = (i: number): number => m[i] ?? 0;
  return [
    g(0) * x + g(4) * y + g(8) * z + g(12),
    g(1) * x + g(5) * y + g(9) * z + g(13),
    g(2) * x + g(6) * y + g(10) * z + g(14),
    g(3) * x + g(7) * y + g(11) * z + g(15),
  ];
}

/**
 * Where a camera-relative point of this frame was on screen last frame: uv, 0..1 across
 * the target with v down, or null when it was behind the camera. `prevViewProj` is the
 * frame uniform of that name (this frame's camera-relative position to last frame's clip
 * space, without jitter).
 */
export function reprojectUv(
  prevViewProj: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
): [number, number] | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  const c = transformPoint(prevViewProj, x, y, z);
  if (!Number.isFinite(c[3]) || c[3] <= 0) return null;
  const u = (c[0] / c[3]) * 0.5 + 0.5;
  const v = 0.5 - (c[1] / c[3]) * 0.5;
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  return [u, v];
}

/**
 * Whether last frame's cloud at `prevUv` may be blended into this pixel. `marchEnd` is
 * how far a pixel's march was allowed to go: the nearer of the opaque surface and the
 * end of the layer. If it changed, something came between the camera and the cloud or
 * moved out of the way, and the history shows the wrong thing: too little cloud where a
 * surface used to hide it, or cloud painted over a surface that is now in front.
 */
export function historyValid(
  prevUv: readonly [number, number] | null,
  marchEndNowM: number,
  marchEndHistoryM: number,
): boolean {
  if (!prevUv) return false;
  const u = prevUv[0];
  const v = prevUv[1];
  if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u > 1 || v < 0 || v > 1) {
    return false;
  }
  if (!Number.isFinite(marchEndNowM) || !Number.isFinite(marchEndHistoryM)) return false;
  const tolerance = Math.max(
    CLOUD_HISTORY_DEPTH_TOLERANCE * marchEndNowM,
    CLOUD_HISTORY_DEPTH_SLACK_M,
  );
  return Math.abs(marchEndNowM - marchEndHistoryM) <= tolerance;
}

/** Henyey-Greenstein phase function. */
export function henyeyGreenstein(mu: number, g: number): number {
  if (!Number.isFinite(mu) || !Number.isFinite(g)) return 0;
  const cg = Math.min(Math.max(g, -0.9999), 0.9999);
  const cmu = Math.min(Math.max(mu, -1), 1);
  const g2 = cg * cg;
  return (1 - g2) / (4 * Math.PI * Math.max(1 + g2 - 2 * cg * cmu, 1e-4) ** 1.5);
}

/** Maximum empty-space jump inside cloudy weather (metres) to prevent skipping cumulus lobes. */
export const CLOUD_EMPTY_CLOUD_MAX_JUMP_M = 420;
/** Maximum empty-space jump outside weather/height envelope (metres, < 1 weather texel). */
export const CLOUD_EMPTY_FAST_MAX_JUMP_M = 900;

export interface CloudMarchStepConfig {
  readonly effectiveSteps: number;
  readonly dtM: number;
  readonly maxCloudEmptyStride: number;
  readonly maxFastSkipStride: number;
}

/**
 * Computes effective march steps, step length `dtM`, and physical metre-capped empty-space
 * strides matching `CLOUD_MARCH_WGSL` line for line (#1207).
 */
export function cloudMarchStepConfig(
  t0M: number,
  t1M: number,
  cloudSteps: number,
  maxEmptyStride: number,
): CloudMarchStepConfig {
  const safeSteps = Math.max(1, Math.floor(Number.isFinite(cloudSteps) ? cloudSteps : 1));
  const safeMaxStride = Math.max(
    1,
    Math.floor(Number.isFinite(maxEmptyStride) ? maxEmptyStride : 1),
  );
  const safeT0 = Number.isFinite(t0M) ? Math.max(0, t0M) : 0;
  const segLen = Number.isFinite(t1M) ? Math.max(0, t1M - safeT0) : 0;
  if (!(segLen > 0)) {
    return { effectiveSteps: 0, dtM: 0, maxCloudEmptyStride: 1, maxFastSkipStride: 1 };
  }
  const baseStepM = Math.max(150, safeT0 * 0.016);
  const minSteps = Math.min(safeSteps, 20);
  const effectiveSteps = Math.min(safeSteps, Math.max(minSteps, Math.ceil(segLen / baseStepM)));
  const dtM = segLen / effectiveSteps;
  const maxCloudEmptyStride = Math.min(
    Math.min(safeMaxStride, 2),
    Math.max(1, Math.trunc(CLOUD_EMPTY_CLOUD_MAX_JUMP_M / Math.max(dtM, 1))),
  );
  const maxFastSkipStride = Math.min(
    safeMaxStride,
    Math.max(1, Math.trunc(CLOUD_EMPTY_FAST_MAX_JUMP_M / Math.max(dtM, 1))),
  );
  return { effectiveSteps, dtM, maxCloudEmptyStride, maxFastSkipStride };
}

export interface CloudHorizonRange {
  readonly maxDistM: number;
  readonly fadeStartM: number;
  readonly fadeEndM: number;
  readonly horizonDissolve: number;
  readonly weatherExtentM: number;
  readonly flyFactor: number;
}

/**
 * Computes altitude-adaptive cloud horizon reach and aerial fade parameters.
 * Strictly invariant (`maxDistM = 70 km`, `horizonDissolve = 0`, `weatherExtentM = base`) at
 * eye level (`camHM <= 20 m`), and smoothly expands up to `150 km` (capped at `0.12 * R` on
 * tiny ringlets to keep parabolic shell height accurate) when flying so the cloud deck stretches
 * naturally across the Ringworld horizon instead of terminating in a foreground strip.
 */
export function cloudHorizonRange(
  camHM: number,
  ringRadiusM: number,
  baseWeatherExtentM = 160_000,
): CloudHorizonRange {
  const safeBaseExtent =
    Number.isFinite(baseWeatherExtentM) && baseWeatherExtentM > 0 ? baseWeatherExtentM : 160_000;
  const safeCamH = Number.isFinite(camHM) ? camHM : 0;
  if (safeCamH <= CLOUD_FLY_ALT_START_M) {
    return {
      maxDistM: CLOUD_MAX_DISTANCE_M,
      fadeStartM: CLOUD_MAX_DISTANCE_M * 0.48,
      fadeEndM: CLOUD_MAX_DISTANCE_M * 0.96,
      horizonDissolve: 0,
      weatherExtentM: safeBaseExtent,
      flyFactor: 0,
    };
  }
  const flyFactor = smoothstep(CLOUD_FLY_ALT_START_M, CLOUD_FLY_ALT_FULL_M, safeCamH);
  const ringCapM =
    Number.isFinite(ringRadiusM) && ringRadiusM > 0
      ? Math.max(CLOUD_MAX_DISTANCE_M, Math.min(CLOUD_FLY_MAX_DISTANCE_M, ringRadiusM * 0.12))
      : CLOUD_MAX_DISTANCE_M;
  const maxDistM = CLOUD_MAX_DISTANCE_M + (ringCapM - CLOUD_MAX_DISTANCE_M) * flyFactor;
  const fadeStartM = maxDistM * (0.48 + 0.08 * flyFactor);
  const fadeEndM = maxDistM * (0.96 + 0.02 * flyFactor);
  const horizonDissolve = 0.42 * flyFactor;
  const neededExtentM = maxDistM * 2.1;
  const weatherExtentM =
    neededExtentM <= safeBaseExtent
      ? safeBaseExtent
      : safeBaseExtent +
        Math.ceil((neededExtentM - safeBaseExtent) / CLOUD_WEATHER_EXTENT_STEP_M) *
          CLOUD_WEATHER_EXTENT_STEP_M;
  return {
    maxDistM,
    fadeStartM,
    fadeEndM,
    horizonDissolve,
    weatherExtentM,
    flyFactor,
  };
}

/**
 * Scales a cloud layer's `baseM`/`topM` proportionally into `out` when `ringRadiusM` is small
 * enough that the layer would exceed `CLOUD_CYLINDER_MAX_TOP_FRAC * ringRadiusM` (for example on
 * O'Neill Island Three, `R = 3,200 m`, where the default `1,500–4,000 m` Ringworld cloud deck
 * otherwise extends past the central spin axis and turns the axial interior into solid fog).
 * Open rings (`R >= 200 km`) and Rama (`R = 8 km`, `0.5 * R = 4,000 m`) remain bit-exact unchanged.
 */
export function fitCloudLayerToRadius(
  baseM: number,
  topM: number,
  ringRadiusM: number,
  out: Pick<CloudLayer, 'baseM' | 'topM'>,
): void {
  if (
    Number.isFinite(ringRadiusM) &&
    ringRadiusM > 0 &&
    Number.isFinite(baseM) &&
    Number.isFinite(topM) &&
    topM > baseM
  ) {
    const maxTopM = ringRadiusM * CLOUD_CYLINDER_MAX_TOP_FRAC;
    if (topM > maxTopM) {
      const scale = maxTopM / topM;
      out.baseM = baseM * scale;
      out.topM = maxTopM;
      return;
    }
  }
  out.baseM = baseM;
  out.topM = topM;
}

/** Clamps cloud coverage safely to `[0, 1]` (#6495). */
export function clampCloudCoverage(coverage: number): number {
  return clamp01(coverage);
}

/**
 * Star light reaching the eye from one sample, per unit of star radiance: the two-lobe
 * phase and Beer's law, summed over the multiple-scattering octaves. `opticalDepthToStar`
 * is density times metres towards the star (not yet times sigma), `mu` the cosine between
 * the view ray and the star.
 */
export function starLightEnergy(opticalDepthToStar: number, mu: number): number {
  if (!Number.isFinite(opticalDepthToStar) || !Number.isFinite(mu)) return 0;
  const od = Math.max(0, opticalDepthToStar);
  let energy = 0;
  let a = 1;
  let b = 1;
  let c = 1;
  for (let o = 0; o < CLOUD_MS_OCTAVES; o++) {
    const forward = henyeyGreenstein(mu * c, CLOUD_PHASE_FORWARD_G);
    const back = henyeyGreenstein(mu * c, CLOUD_PHASE_BACK_G);
    const phase = forward + (back - forward) * CLOUD_PHASE_BACK_SHARE;
    energy += a * phase * Math.exp(-CLOUD_SIGMA_PER_M * od * b);
    a *= CLOUD_MS_ENERGY;
    b *= CLOUD_MS_EXTINCTION;
    c *= CLOUD_MS_ECCENTRICITY;
  }
  return energy;
}
