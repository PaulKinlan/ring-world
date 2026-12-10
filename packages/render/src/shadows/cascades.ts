// Cascaded shadow maps, the arithmetic: where each cascade ends and the matrix that takes a
// camera-relative position into that cascade's map. Pure TypeScript, no WebGPU, so it is
// tested in Node (cascades.test.ts). `cascade-part.ts` calls it once a frame.
//
// What a cascade is here
//
// - Cascade i ends at `far[i]` metres from the camera, measured as the straight-line
//   distance `length(p)` of a camera-relative position (not the depth along the view).
// - Cascade i covers the WHOLE of the view frustum from the camera out to `far[i]`, not
//   only the slice beyond `far[i - 1]`. Any point the camera can see that is nearer than
//   `far[i]` is inside map i, at least CASCADE_MARGIN_TEXELS from its edge. So the shader
//   may blend from cascade i to i + 1 over any width it likes, and the pick is one
//   `length()` and a compare.
// - The map of a cascade is square and covers a sphere round that region. A sphere does
//   not change size when the camera turns, so a texel always covers the same ground, and
//   the sphere's centre is moved onto a whole texel of a grid fixed in absolute light
//   space: the map does not swim when the camera moves or turns (it steps by whole texels).
//
// Clip space (the contract in layout.ts): clip = viewProj * vec4(p, 1), w is 1,
//   x: -1..1 across the map, +x is `right` of the light,
//   y: -1..1, +y is `up` of the light (texture v runs the other way: uv = xy * (0.5, -0.5) + 0.5),
//   z: 0..1, 0 nearest the star.
// The light's right, up and away-from-star axes have the same handedness as the camera's
// right, up and forward, so front faces wind clockwise in the map as they do on screen.
// With the star at the zenith, right is +u and up is +s.
//
// Everything is written into arrays the caller owns: nothing here allocates per call.
import type { QualityLevel } from '@arcward/core';
import { MAX_CASCADES, SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { tryComputeCascadesWasm } from './wasm/runtime.ts';

/** How far from the camera cascade shadows reach, metres. Beyond it only the height field shades. */
export const SHADOW_DISTANCE_M: Readonly<Record<QualityLevel, number>> = {
  laptop: 400,
  hero: 1200,
};

/** The near distance the split formula starts from, metres. Not a clip plane: cascade 0 starts at the camera. */
export const SPLIT_NEAR_M = 2;
/** Split weighting: 1 is geometric (each cascade the same ratio longer), 0 is equal lengths. */
export const SPLIT_LAMBDA = 0.85;
/** The share of each cascade's reach, at its far end, over which `shadowAt` blends into the next one. */
export const CASCADE_BLEND_FRACTION = 0.1;
/** The share of the shadow distance over which the last cascade fades out to fully lit. */
export const CASCADE_FADE_FRACTION = 0.1;
/**
 * Texels between any visible point of a cascade and the edge of its map. Half a texel is
 * used up by snapping; the rest (3.5) is for the filter radius plus the receiver's offset.
 */
export const CASCADE_MARGIN_TEXELS = 4;
/**
 * How far towards the star, beyond the sphere a cascade covers, a caster is still drawn
 * at its true depth, metres. A caster nearer the star than that is flattened onto the
 * near plane by `shadowCasterClip` (casters.ts), which still shades everything behind it.
 */
export const CASTER_REACH_M = 1000;
/**
 * The radius of a cascade is rounded up to one of this many steps per doubling (9% apart),
 * so that a small change of field of view or aspect does not change the texel size.
 */
export const RADIUS_STEPS_PER_OCTAVE = 8;

// Exact IEEE-754 f64 values of 2^(r / 8) for r = 0..7, matching `cascades-kernel.wat` so
// `cascadeRadius` is bit-identical across arm64 and x86-64 (no 1-ULP libm `pow` drift).
const RADIUS_OCTAVE_MANTISSA = [
  1.0,
  1.0905077326652577,
  1.189207115002721,
  1.2968395546510096,
  Math.SQRT2,
  1.5422108254079407,
  1.681792830507429,
  1.8340080864093424,
] as const;

/**
 * The distances at which `count` cascades end: the usual blend of geometric and equal
 * splits between `nearM` and `farM`. Writes out[offset .. offset + count), ascending,
 * the last exactly `farM`.
 */
export function cascadeSplits(
  count: number,
  nearM: number,
  farM: number,
  lambda: number,
  out: Float32Array | Float64Array,
  offset = 0,
): void {
  for (let i = 1; i <= count; i++) {
    const f = i / count;
    const geometric = nearM * (farM / nearM) ** f;
    const equal = nearM + (farM - nearM) * f;
    out[offset + i - 1] = i === count ? farM : lambda * geometric + (1 - lambda) * equal;
  }
}

/**
 * The smallest sphere round the part of the view frustum within `farM` of the camera.
 * out[0] is how far along the view direction its centre is, out[1] its radius, metres.
 */
export function cascadeSphere(
  farM: number,
  fovRad: number,
  aspect: number,
  out: Float64Array,
): void {
  // The corner rays are the widest: their angle from the view direction has this cosine.
  const far = Number.isFinite(farM) && farM > 0 ? farM : 0;
  const fov = Number.isFinite(fovRad) ? Math.min(3, Math.max(0.01, fovRad)) : 1.2;
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const th = Math.tan(fov / 2);
  const k = 1 / Math.sqrt(1 + th * th * (1 + a * a));
  if (k * k >= 0.5) {
    // Narrow view: the camera and the far corners are equally far from the centre.
    out[0] = far / (2 * k);
    out[1] = out[0];
  } else {
    // Wide view: the centre sits level with the far corners.
    out[0] = far * k;
    out[1] = far * Math.sqrt(1 - k * k);
  }
}

/** `radiusM` with the edge margin added, rounded up to the next radius step. */
export function cascadeRadius(radiusM: number, mapSize: number): number {
  const minSize = 2 * CASCADE_MARGIN_TEXELS + 1;
  const safeSize = Number.isFinite(mapSize) && mapSize >= minSize ? mapSize : minSize;
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 1e-6;
  const padded = safeR / (1 - (2 * CASCADE_MARGIN_TEXELS) / safeSize);
  // The small bias keeps a radius that is already on a step from being pushed to the next
  // one by rounding in log2.
  const step = Math.ceil(Math.log2(padded) * RADIUS_STEPS_PER_OCTAVE - 1e-9);
  if (Number.isSafeInteger(step) && step >= -8176 && step <= 8183) {
    return (RADIUS_OCTAVE_MANTISSA[step & 7] as number) * 2 ** (step >> 3);
  }
  return 2 ** (step / RADIUS_STEPS_PER_OCTAVE);
}

/**
 * The light's axes for a star in direction (x, y, z), a unit vector with z > 0: writes
 * `right` to out[0..3) and `up` to out[3..6). Continuous over the whole upper hemisphere
 * (no axis flip as the star crosses the sky), and at the zenith right is +u, up is +s.
 */
export function lightAxes(x: number, y: number, z: number, out: Float64Array): void {
  // Duff et al., "Building an Orthonormal Basis, Revisited" (2017), for z > -1.
  const a = 1 / (1 + z);
  const b = -x * y * a;
  out[0] = b;
  out[1] = 1 - y * y * a;
  out[2] = -y;
  out[3] = 1 - x * x * a;
  out[4] = b;
  out[5] = -x;
}

/** What `computeCascades` reads. Reuse one object: set the fields, then call. */
export interface CascadeInput {
  /** Direction to the star, local frame (x = +s, y = +u, z = up). Normalised here. */
  sunX: number;
  sunY: number;
  sunZ: number;
  /** The camera's absolute position, float64 metres: along the ring, across it, height. */
  camS: number;
  camU: number;
  camH: number;
  yaw: number;
  pitch: number;
  /** Vertical field of view, radians. */
  fovRad: number;
  /** Width over height. */
  aspect: number;
  /** Cascades wanted: QUALITY_TIERS[level].shadowCascades. */
  cascades: number;
  /** Texels per side of one cascade: QUALITY_TIERS[level].shadowMapSize. */
  mapSize: number;
  /** Where the last cascade ends, metres: SHADOW_DISTANCE_M[level]. */
  distanceM: number;
}

export function createCascadeInput(): CascadeInput {
  return {
    sunX: 0,
    sunY: 0,
    sunZ: 1,
    camS: 0,
    camU: 0,
    camH: 0,
    yaw: 0,
    pitch: 0,
    fovRad: 1.2,
    aspect: 16 / 9,
    cascades: 2,
    mapSize: 1024,
    distanceM: SHADOW_DISTANCE_M.laptop,
  };
}

/** The cascades of one frame, for the pass that draws them and for casters that cull. */
export interface CascadeFrame {
  /** Cascades in use this frame. 0 when the star is at or below the horizon. */
  count: number;
  mapSize: number;
  /** count x 16 floats, column-major: camera-relative position to cascade clip space. */
  readonly viewProj: Float32Array;
  /** Per cascade: the distance from the camera at which it ends, metres. */
  readonly farM: Float64Array;
  /**
   * Per cascade, 4 numbers: the centre (camera-relative, metres, after snapping) and the
   * radius of the sphere its map covers. A caster can shade that sphere only if it lies
   * within `radius` of the line through the centre along `sun`, on the star's side of it.
   */
  readonly sphere: Float64Array;
  /** Per cascade: the side of one texel, metres. */
  readonly texelM: Float64Array;
  /** Per cascade: the distance along the light that clip z 0..1 spans, metres. */
  readonly depthRangeM: Float64Array;
  /** Unit direction to the star, local frame. */
  readonly sun: Float64Array;
  /**
   * Bitmask (bit `i` = cascade `i`) of cascades that may be re-drawn this frame. Bits are
   * cleared for far cascades the shadow pass already knows it will reuse from an earlier frame,
   * so a caster can skip culling work for them. It is only a hint for culling: casters must still
   * report their full `activeCascadeMask`. All bits are set unless the cascade part clears some.
   */
  drawHint: number;
}

export function createCascadeFrame(): CascadeFrame {
  return {
    count: 0,
    mapSize: 0,
    viewProj: new Float32Array(MAX_CASCADES * 16),
    farM: new Float64Array(MAX_CASCADES),
    sphere: new Float64Array(MAX_CASCADES * 4),
    texelM: new Float64Array(MAX_CASCADES),
    depthRangeM: new Float64Array(MAX_CASCADES),
    sun: new Float64Array(3),
    drawHint: 0xffffffff,
  };
}

const scratchFar = new Float64Array(MAX_CASCADES);
const scratchSphere = new Float64Array(2);
const scratchAxes = new Float64Array(6);

/** x modulo m, in [0, m). */
function mod(x: number, m: number): number {
  const r = x % m;
  return r < 0 ? r + m : r;
}

/**
 * Computes this frame's cascades. Writes `cascadeViewProj`, `cascadeFar` and `cascadeInfo`
 * of the shadow uniform block `uniforms` (SHADOW_UNIFORM_OFFSETS), and `frame` when given.
 * Returns the cascade count: 0 when the star is at or below the horizon (sunZ <= 0), when
 * its direction is not a usable vector, or when `input.cascades` is 0. With a count of 0
 * the matrices are left as they were; `cascadeFar` is zeroed and `cascadeInfo` still
 * carries the map size.
 */
export function computeCascades(
  input: CascadeInput,
  uniforms: Float32Array,
  frame?: CascadeFrame,
): number {
  const O = SHADOW_UNIFORM_OFFSETS;
  const wasmCount = tryComputeCascadesWasm(
    input,
    uniforms,
    O.cascadeViewProj,
    O.cascadeFar,
    O.cascadeInfo,
    frame,
  );
  if (wasmCount >= 0) return wasmCount;
  return computeCascadesTs(input, uniforms, frame);
}

/** Pure TypeScript reference implementation of `computeCascades` (fallback when Wasm is inactive). */
export function computeCascadesTs(
  input: CascadeInput,
  uniforms: Float32Array,
  frame?: CascadeFrame,
): number {
  const O = SHADOW_UNIFORM_OFFSETS;
  const mapSize =
    Number.isFinite(input.mapSize) && input.mapSize >= 1 ? Math.floor(input.mapSize) : 1;
  const distanceM = input.distanceM;
  const len = Math.hypot(input.sunX, input.sunY, input.sunZ);
  let count = Number.isFinite(input.cascades)
    ? Math.min(MAX_CASCADES, Math.max(0, Math.floor(input.cascades)))
    : 0;
  const validPose =
    Number.isFinite(input.camS) &&
    Number.isFinite(input.camU) &&
    Number.isFinite(input.camH) &&
    Number.isFinite(input.yaw) &&
    Number.isFinite(input.pitch);
  // `!(a > b)` rather than `a <= b`, so a NaN counts as "no shadow" too.
  if (
    !(len > 1e-9) ||
    !(input.sunZ > 0) ||
    !(distanceM > 0) ||
    !Number.isFinite(distanceM) ||
    !Number.isFinite(len) ||
    mapSize <= 2 * CASCADE_MARGIN_TEXELS ||
    !validPose
  ) {
    count = 0;
  }

  uniforms[O.cascadeInfo] = count;
  uniforms[O.cascadeInfo + 1] = mapSize;
  uniforms[O.cascadeInfo + 2] = 1 / mapSize;
  uniforms[O.cascadeInfo + 3] = count > 0 ? distanceM * CASCADE_FADE_FRACTION : 0;
  for (let i = 0; i < MAX_CASCADES; i++) uniforms[O.cascadeFar + i] = 0;
  if (frame) {
    frame.count = count;
    frame.mapSize = mapSize;
  }
  if (count === 0) return 0;

  const sx = input.sunX / len;
  const sy = input.sunY / len;
  const sz = input.sunZ / len;
  lightAxes(sx, sy, sz, scratchAxes);
  const rx = scratchAxes[0] as number;
  const ry = scratchAxes[1] as number;
  const rz = scratchAxes[2] as number;
  const ux = scratchAxes[3] as number;
  const uy = scratchAxes[4] as number;
  const uz = scratchAxes[5] as number;
  if (frame) {
    frame.sun[0] = sx;
    frame.sun[1] = sy;
    frame.sun[2] = sz;
  }

  // The camera's view direction (frame/camera.ts).
  const cp = Math.cos(input.pitch);
  const fx = cp * Math.cos(input.yaw);
  const fy = cp * Math.sin(input.yaw);
  const fz = Math.sin(input.pitch);

  // The camera's absolute position along the light's right and up. On a great ring these
  // are near 1e12 m, where float64 resolves 0.1 mm; only the remainder after whole texels
  // is used below, and `%` is exact, so the snap adds no error of its own.
  const camRight = rx * input.camS + ry * input.camU + rz * input.camH;
  const camUp = ux * input.camS + uy * input.camU + uz * input.camH;

  cascadeSplits(count, Math.min(SPLIT_NEAR_M, distanceM / 2), distanceM, SPLIT_LAMBDA, scratchFar);

  for (let i = 0; i < count; i++) {
    const far = scratchFar[i] as number;
    cascadeSphere(far, input.fovRad, input.aspect, scratchSphere);
    const ahead = scratchSphere[0] as number;
    const radius = cascadeRadius(scratchSphere[1] as number, mapSize);
    const texel = (2 * radius) / mapSize;

    // The sphere's centre, camera-relative, in the light's axes.
    const cxFree = (rx * fx + ry * fy + rz * fz) * ahead;
    const cyFree = (ux * fx + uy * fy + uz * fz) * ahead;
    // Move it to the nearest whole texel of the absolute grid: at most half a texel.
    const half = texel / 2;
    const cx = cxFree - (mod(mod(camRight, texel) + cxFree + half, texel) - half);
    const cy = cyFree - (mod(mod(camUp, texel) + cyFree + half, texel) - half);
    // Depth: metres away from the star, 0 at the camera.
    const cz = -(sx * fx + sy * fy + sz * fz) * ahead;
    const range = 2 * radius + CASTER_REACH_M;
    const near = cz - radius - CASTER_REACH_M;

    const ir = 1 / radius;
    const id = 1 / range;
    const m = O.cascadeViewProj + i * 16;
    // Column-major, index = column * 4 + row. Rows: right / r, up / r, -sun / range, (0, 0, 0, 1).
    uniforms[m] = rx * ir;
    uniforms[m + 1] = ux * ir;
    uniforms[m + 2] = -sx * id;
    uniforms[m + 3] = 0;
    uniforms[m + 4] = ry * ir;
    uniforms[m + 5] = uy * ir;
    uniforms[m + 6] = -sy * id;
    uniforms[m + 7] = 0;
    uniforms[m + 8] = rz * ir;
    uniforms[m + 9] = uz * ir;
    uniforms[m + 10] = -sz * id;
    uniforms[m + 11] = 0;
    uniforms[m + 12] = -cx * ir;
    uniforms[m + 13] = -cy * ir;
    uniforms[m + 14] = -near * id;
    uniforms[m + 15] = 1;
    uniforms[O.cascadeFar + i] = far;

    if (frame) {
      for (let j = 0; j < 16; j++) frame.viewProj[i * 16 + j] = uniforms[m + j] as number;
      frame.farM[i] = far;
      // Back from the light's axes to the local frame: centre = right cx + up cy - sun cz.
      frame.sphere[i * 4] = rx * cx + ux * cy - sx * cz;
      frame.sphere[i * 4 + 1] = ry * cx + uy * cy - sy * cz;
      frame.sphere[i * 4 + 2] = rz * cx + uz * cy - sz * cz;
      frame.sphere[i * 4 + 3] = radius;
      frame.texelM[i] = texel;
      frame.depthRangeM[i] = range;
    }
  }
  return count;
}
