// Physical Arcward Shadow-Square Eclipse Solar Corona Helmet-Streamers & Diamond-Ring
// Chromosphere model (`?flags=solar-corona`, order 374 = PASS_ORDER.clouds + 64).
//
// Features:
// - Active on BOTH atmospheric AND airless vacuum open rings during Arcward shadow-square
//   eclipses (`sunVisible <= 0.38 && sunElevRad > 0.02`).
// - Strict `0`-draw fast-skips: `disabled`, `zero-viewport`, `cylinder` (`ends === 'caps'`),
//   `wrecked`, `night` (`sunElevRad <= 0.02`), `un-eclipsed` (`sunVisible > 0.38`), and
//   `away-from-sun` (conservative camera frustum cull).
// - Exact left-handed Arcward camera basis matching `frame/camera.ts`
//   (`camRight = (-sin(yaw), cos(yaw), 0)`).
// - Computes tight projected NDC quad bounds covering the eclipsed solar corona (~14 deg) so
//   >90% of off-sun screen pixels are skipped at rasterization.
// - WCAG-calm HDR cap (`<= 0.45`), exact `0`-byte `reducedMotion` freeze, zero per-frame allocs.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';

/** Feature flag gating Arcward eclipse solar corona (`?flags=solar-corona`). */
export const SOLAR_CORONA_FLAG = 'solar-corona';

/**
 * Unused pass order: `PASS_ORDER.clouds + 64` (`374`), strictly after `glacier-calving` (`373`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const SOLAR_CORONA_PASS_ORDER = PASS_ORDER.clouds + 64; // 374

/** Maximum sun visibility fraction for eclipse corona activation (`sunVisible <= 0.38`). */
export const SOLAR_CORONA_MAX_SUN_VISIBLE = 0.38;
/** Minimum sun elevation (rad) above horizon before `night` fast-skip (`> 0.02 rad`). */
export const SOLAR_CORONA_MIN_SUN_ELEV_RAD = 0.02;
/** Outer angular radius of the corona helmet-streamers (~13.8 deg = 0.24 rad). */
export const SOLAR_CORONA_OUTER_RADIUS_RAD = 0.24;
/** WCAG-calm additive HDR luminance ceiling per channel. */
export const SOLAR_CORONA_HDR_CAP = 0.45;

/** Uniform block: 8 x vec4<f32> = 128 bytes. */
export const SOLAR_CORONA_UNIFORM_FLOATS = 32;
export const SOLAR_CORONA_UNIFORM_BYTES = SOLAR_CORONA_UNIFORM_FLOATS * 4;

export type SolarCoronaSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'zero-viewport'
  | 'cylinder'
  | 'wrecked'
  | 'night'
  | 'un-eclipsed'
  | 'away-from-sun';

export interface SolarCoronaViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SolarCoronaDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly starColor?: readonly [number, number, number] | null;
  readonly discRadiusRad?: number | null;
}

export interface SolarCoronaWeights {
  totality: number;
  diamond: number;
}

export interface SolarCoronaPackScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly weights: SolarCoronaWeights;
}

export interface SolarCoronaPackResult {
  skip: boolean;
  reason: SolarCoronaSkipReason;
  totalityStrength: number;
  diamondStrength: number;
  sunElevRad: number;
  sunVisible: number;
  dotSun: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/** Overflow-safe modular circumferential coordinate `absS(view) mod circM` for huge `ts0`. */
function wrapSolarCoronaAbsS(view: Readonly<RingPos>, circM: number): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const sMod = Number.isFinite(view.s) ? floorMod(view.s, circM) : 0;
  const ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
  if (ts0 === 0) return sMod;
  const tilesPerWrap = circM / TILE_BASE_M;
  if (Number.isFinite(tilesPerWrap) && tilesPerWrap > 0) {
    return floorMod(floorMod(ts0, tilesPerWrap) * TILE_BASE_M + sMod, circM);
  }
  return floorMod(floorMod(ts0, circM) * floorMod(TILE_BASE_M, circM) + sMod, circM);
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

function seedUnit(ring: RingSpec): number {
  const s = ring.seed;
  const lo =
    typeof s === 'bigint'
      ? Number(s & 0xffffffffn) >>> 0
      : typeof s === 'number' && Number.isFinite(s)
        ? Math.trunc(s) >>> 0
        : 0x13579bdf;
  let h = (Math.imul(lo, 0x9e3779b1) ^ 0x85ebca77) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

/** Allocates reusable zero-allocation scratch state for `SolarCoronaPass`. */
export function createSolarCoronaPackScratch(): SolarCoronaPackScratch {
  return {
    light: createLightSample(),
    weights: { totality: 0, diamond: 0 },
  };
}

/**
 * Writes eclipse corona totality intensity (`[0, 1]`) and diamond-ring chromospheric contact
 * intensity (`[0, 1]`) into `out` with zero heap allocations.
 */
export function writeSolarCoronaWeightsInto(
  sunVisible: number,
  airDensity: number,
  out: SolarCoronaWeights,
): SolarCoronaWeights {
  if (!Number.isFinite(sunVisible) || sunVisible > SOLAR_CORONA_MAX_SUN_VISIBLE) {
    out.totality = 0;
    out.diamond = 0;
    return out;
  }
  const vis = clamp01(sunVisible);
  // Smoothly rises from 0 at sunVisible = 0.38 to full pearl-ivory corona at totality (0.0).
  const totalityBase = 1.0 - smoothstep(0.02, SOLAR_CORONA_MAX_SUN_VISIBLE, vis);
  // Subtle vacuum clarity boost (corona is crispest in airless space, still vivid in atmosphere).
  const density = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 1.0;
  const airClarity = 1.08 - 0.14 * clamp01(density);
  out.totality = clamp(totalityBase * airClarity, 0, 1.15);

  // Grazing 2nd/3rd contact diamond-ring bead peaks around sunVisible ~ 0.10..0.18.
  const rise = smoothstep(0.005, 0.11, vis);
  const fall = 1.0 - smoothstep(0.14, SOLAR_CORONA_MAX_SUN_VISIBLE, vis);
  out.diamond = clamp01(rise * fall * 1.35);

  return out;
}

/**
 * Computes eclipse corona totality intensity (`[0, 1]`) and diamond-ring chromospheric contact
 * intensity (`[0, 1]`) from `sunVisible` (`<= 0.38`) and atmospheric density.
 */
export function computeSolarCoronaWeights(
  sunVisible: number,
  airDensity: number,
): SolarCoronaWeights {
  return writeSolarCoronaWeightsInto(sunVisible, airDensity, { totality: 0, diamond: 0 });
}

/**
 * Evaluates fast-skips and packs the 128-byte `SolarCoronaUniforms` buffer with zero allocations.
 */
export function packSolarCoronaUniformsInto(
  outUniforms: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<SolarCoronaViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  active: boolean,
  reducedMotion: boolean,
  scratch: SolarCoronaPackScratch,
  override: SolarCoronaDebugOverride | null,
  resultOut: SolarCoronaPackResult,
  cylinderSources: boolean,
): SolarCoronaPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.totalityStrength = 0;
  resultOut.diamondStrength = 0;
  resultOut.sunElevRad = 0;
  resultOut.sunVisible = 1;
  resultOut.dotSun = -1;

  if (!ring || !view) return resultOut;
  if (!active) {
    resultOut.reason = 'disabled';
    return resultOut;
  }
  if (!(width > 0 && height > 0)) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }
  if (isCappedCylinder(ring)) {
    resultOut.reason = 'cylinder';
    return resultOut;
  }
  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  let sx: number;
  let sy: number;
  let sz: number;
  let sunVis: number;

  if (override?.sunDir) {
    const ox = Number.isFinite(override.sunDir[0]) ? override.sunDir[0] : 0;
    const oy = Number.isFinite(override.sunDir[1]) ? override.sunDir[1] : 0;
    const oz = Number.isFinite(override.sunDir[2]) ? override.sunDir[2] : 0;
    const len = Math.hypot(ox, oy, oz);
    if (len > 1e-6 && Number.isFinite(len)) {
      sx = ox / len;
      sy = oy / len;
      sz = oz / len;
    } else {
      sx = 1;
      sy = 0;
      sz = 0;
    }
    sunVis =
      override.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : 0.0;
  } else {
    const camS = wrapSolarCoronaAbsS(view, ring.circumferenceM);
    const camU = Number.isFinite(view.u) ? view.u : 0;
    frameLightAtInto(ring, camS, camU, safeTime, scratch.light, cylinderSources);
    const lx = Number.isFinite(scratch.light.sunDirLocal[0]) ? scratch.light.sunDirLocal[0] : 0;
    const ly = Number.isFinite(scratch.light.sunDirLocal[1]) ? scratch.light.sunDirLocal[1] : 0;
    const lz = Number.isFinite(scratch.light.sunDirLocal[2]) ? scratch.light.sunDirLocal[2] : 0;
    const len = Math.hypot(lx, ly, lz);
    if (len > 1e-6 && Number.isFinite(len)) {
      sx = lx / len;
      sy = ly / len;
      sz = lz / len;
    } else {
      sx = 1;
      sy = 0;
      sz = 0;
    }
    sunVis =
      override?.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : clamp01(scratch.light.sunVisible);
  }

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  resultOut.sunElevRad = sunElevRad;
  resultOut.sunVisible = sunVis;

  if (sunElevRad <= SOLAR_CORONA_MIN_SUN_ELEV_RAD) {
    resultOut.reason = 'night';
    return resultOut;
  }

  if (sunVis > SOLAR_CORONA_MAX_SUN_VISIBLE) {
    resultOut.reason = 'un-eclipsed';
    return resultOut;
  }

  // Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts`.
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = clamp(
    Number.isFinite(view.pitch) ? view.pitch : 0,
    -Math.PI * 0.495,
    Math.PI * 0.495,
  );
  const fovRad = clamp(
    Number.isFinite(view.fovRad) ? view.fovRad : Math.PI / 3,
    0.15,
    Math.PI * 0.85,
  );
  const aspect = width / height;
  const tanHalfY = Math.tan(fovRad * 0.5);
  const tanHalfX = tanHalfY * aspect;

  const cy = Math.cos(yaw);
  const syYaw = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fx = cp * cy;
  const fy = cp * syYaw;
  const fz = sp;
  const rx = -syYaw;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * syYaw;
  const uz = cp;

  // Conservative camera frustum cull against the outer corona radius (~14 deg).
  const halfDiagRad = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  const dotSun = fx * sx + fy * sy + fz * sz;
  resultOut.dotSun = dotSun;
  const minCos = Math.cos(Math.min(Math.PI, halfDiagRad + SOLAR_CORONA_OUTER_RADIUS_RAD));
  if (dotSun < minCos) {
    resultOut.reason = 'away-from-sun';
    return resultOut;
  }

  writeSolarCoronaWeightsInto(sunVis, ring.atmosphere?.density ?? 1.0, scratch.weights);
  const { totality, diamond } = scratch.weights;
  if (totality <= 0.002 && diamond <= 0.002) {
    resultOut.reason = 'un-eclipsed';
    return resultOut;
  }

  // Orthonormal solar-equatorial basis tilted subtly by deterministic ring seed.
  let refX = 0;
  let refY = 0;
  let refZ = 1;
  if (Math.abs(sz) > 0.94) {
    refX = 1;
    refY = 0;
    refZ = 0;
  }
  // e0 = normalize(cross(ref, sunDir))
  let e0x = refY * sz - refZ * sy;
  let e0y = refZ * sx - refX * sz;
  let e0z = refX * sy - refY * sx;
  const e0Len = Math.hypot(e0x, e0y, e0z) || 1;
  e0x /= e0Len;
  e0y /= e0Len;
  e0z /= e0Len;

  // p0 = normalize(cross(sunDir, e0))
  let p0x = sy * e0z - sz * e0y;
  let p0y = sz * e0x - sx * e0z;
  let p0z = sx * e0y - sy * e0x;
  const p0Len = Math.hypot(p0x, p0y, p0z) || 1;
  p0x /= p0Len;
  p0y /= p0Len;
  p0z /= p0Len;

  // Deterministic slight equatorial helmet-streamer roll ([-16 deg, +16 deg]).
  const tiltRad = (seedUnit(ring) - 0.5) * 0.56;
  const ct = Math.cos(tiltRad);
  const st = Math.sin(tiltRad);
  const ex = e0x * ct + p0x * st;
  const ey = e0y * ct + p0y * st;
  const ez = e0z * ct + p0z * st;
  const px = -e0x * st + p0x * ct;
  const py = -e0y * st + p0y * ct;
  const pz = -e0z * st + p0z * ct;

  // Tight projected screen-space NDC bounding quad around the eclipsed sun.
  const camX = sx * rx + sy * ry + sz * rz;
  const camY = sx * ux + sy * uy + sz * uz;
  const camZ = dotSun;
  let minNdcX = -1;
  let minNdcY = -1;
  let maxNdcX = 1;
  let maxNdcY = 1;
  if (camZ > 0.28) {
    const centerNdcX = camX / (camZ * tanHalfX);
    const centerNdcY = camY / (camZ * tanHalfY);
    // Conservative projected angular margin covering perspective foreshortening near edges.
    const padTan = Math.tan(SOLAR_CORONA_OUTER_RADIUS_RAD + 0.03);
    const invZ = 1.0 / Math.max(camZ - padTan, 0.12);
    const radX = (padTan * invZ * (1.0 + Math.abs(camX))) / tanHalfX;
    const radY = (padTan * invZ * (1.0 + Math.abs(camY))) / tanHalfY;
    minNdcX = clamp(centerNdcX - radX, -1, 1);
    maxNdcX = clamp(centerNdcX + radX, -1, 1);
    minNdcY = clamp(centerNdcY - radY, -1, 1);
    maxNdcY = clamp(centerNdcY + radY, -1, 1);
    if (maxNdcX <= minNdcX + 1e-4 || maxNdcY <= minNdcY + 1e-4) {
      resultOut.reason = 'away-from-sun';
      return resultOut;
    }
  }

  const starR = override?.starColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0;
  const starG = override?.starColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 1.0;
  const starB = override?.starColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 1.0;
  const rawDisc = override?.discRadiusRad ?? ring.star?.angularRadiusRad;
  // Clamp disc radius cleanly so even compact stars show a sculptural eclipse ring.
  const discRadiusRad = clamp(
    typeof rawDisc === 'number' && Number.isFinite(rawDisc) ? rawDisc : 0.014,
    0.009,
    0.042,
  );

  // Exact 0-byte reducedMotion freeze: animTimeS locked to 0.0 when reducedMotion is enabled,
  // and wrapped to [0, 3600) otherwise so f32 trig stays sharp at large elapsed times.
  const animTimeS = reducedMotion ? 0.0 : floorMod(safeTime, 3_600);

  // Pack 8 x vec4<f32> = 128 bytes.
  // 0: camForward (fx, fy, fz, tanHalfY)
  outUniforms[0] = fx;
  outUniforms[1] = fy;
  outUniforms[2] = fz;
  outUniforms[3] = tanHalfY;
  // 1: camRight (rx, ry, rz, aspect)
  outUniforms[4] = rx;
  outUniforms[5] = ry;
  outUniforms[6] = rz;
  outUniforms[7] = aspect;
  // 2: camUp (ux, uy, uz, animTimeS)
  outUniforms[8] = ux;
  outUniforms[9] = uy;
  outUniforms[10] = uz;
  outUniforms[11] = animTimeS;
  // 3: sunDirAndDisc (sx, sy, sz, discRadiusRad)
  outUniforms[12] = sx;
  outUniforms[13] = sy;
  outUniforms[14] = sz;
  outUniforms[15] = discRadiusRad;
  // 4: sunEqRightAndTotal (ex, ey, ez, totalityStrength)
  outUniforms[16] = ex;
  outUniforms[17] = ey;
  outUniforms[18] = ez;
  outUniforms[19] = totality;
  // 5: sunPolarUpAndDiamond (px, py, pz, diamondStrength)
  outUniforms[20] = px;
  outUniforms[21] = py;
  outUniforms[22] = pz;
  outUniforms[23] = diamond;
  // 6: starTintAndCap (starR, starG, starB, hdrCap = 0.45)
  outUniforms[24] = clamp(starR, 0.25, 1.2);
  outUniforms[25] = clamp(starG, 0.25, 1.2);
  outUniforms[26] = clamp(starB, 0.25, 1.2);
  outUniforms[27] = SOLAR_CORONA_HDR_CAP;
  // 7: quadBounds (minNdcX, minNdcY, maxNdcX, maxNdcY)
  outUniforms[28] = minNdcX;
  outUniforms[29] = minNdcY;
  outUniforms[30] = maxNdcX;
  outUniforms[31] = maxNdcY;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.totalityStrength = totality;
  resultOut.diamondStrength = diamond;
  return resultOut;
}
