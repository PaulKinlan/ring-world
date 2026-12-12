// Physical 22-degree atmospheric ice-crystal halo & twin sundogs (parhelia) math & uniform packing
// (`?flags=ice-halo`). Zero GPU API dependencies; zero per-frame heap allocations.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';

export const ICE_HALO_FLAG = 'ice-halo';
export const ICE_HALO_PASS_ORDER = SKY_PASS_ORDER + 7; // 267: after sky (260), arch-optics (262), sky-delighters (265); before scene-copy (270)
export const ICE_HALO_UNIFORM_FLOATS = 24; // 96 bytes (6 x vec4f)
export const ICE_HALO_UNIFORM_BYTES = ICE_HALO_UNIFORM_FLOATS * 4;

export const ICE_HALO_MIN_AIR_DENSITY = 0.02;
export const ICE_HALO_MIN_SUN_VIS = 0.05;
export const ICE_HALO_MIN_DOT_FWD = 0.15;
export const ICE_HALO_MAX_HDR_CAP = 0.35;
export const ICE_HALO_DEG = 22.0;
export const ICE_HALO_COS = Math.cos((ICE_HALO_DEG * Math.PI) / 180); // ~0.92718

export type IceHaloSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'night'
  | 'below-horizon'
  | 'behind-camera'
  | 'cylinder-enclosed';

export interface IceHaloViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface IceHaloDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly haloStrength?: number;
  readonly sundogStrength?: number;
}

export interface IceHaloPackScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export interface IceHaloPackResult {
  readonly skip: boolean;
  readonly reason: IceHaloSkipReason;
  readonly haloStrength: number;
  readonly sundogStrength: number;
  readonly sunVisible: number;
  readonly dotFwd: number;
}

export function createIceHaloPackScratch(): IceHaloPackScratch {
  return { light: createLightSample() };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe wrapped circumferential position `floorMod(ts0 * TILE_BASE_M + s, circM)`.
 * Keeps extreme tile indices (e.g. `ts0 = 1e305`) finite and wrapped in `[0, circM)` with `-0 -> 0`.
 */
export function wrapIceHaloAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Rem = floorMod(ts0, circM);
  const sRem = floorMod(s, circM);
  const wrapped = floorMod(ts0Rem * tileRem + sRem, circM);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  return (
    (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
    rec.wrecked === true
  );
}

/**
 * Computes physical ice-crystal 22-degree halo intensity from altitude AGL, atmospheric density,
 * star climate, and sun visibility. Strengthens gracefully above 350 m AGL and on cool/moist rings.
 */
export function computeIceHaloStrength(
  ring: Readonly<RingSpec>,
  camH: number,
  sunVisible: number,
  sunElevSin: number,
): number {
  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (density <= ICE_HALO_MIN_AIR_DENSITY || sunVisible <= ICE_HALO_MIN_SUN_VIS) return 0;

  const altM = Number.isFinite(camH) ? Math.max(0, camH) : 0;
  // Base subtle high-cirrus halo at low altitude (0.34), strengthening strongly above 350 m AGL.
  const altGain = 0.34 + 0.66 * smoothstep(140, 1100, altM);

  const haze = clamp(ring.atmosphere?.haze ?? 0.3, 0, 1);
  const ocean = clamp(ring.oceanFraction ?? 0.3, 0, 1);
  const lum = clamp(ring.star?.luminositySun ?? 1.0, 0.1, 4.0);
  // Cooler / lower-luminosity stars & moist atmospheres carry richer high-altitude ice cirrus.
  const coolBonus = (1 - smoothstep(0.55, 1.35, lum)) * 0.25;
  const moistureBonus = smoothstep(0.05, 0.55, ocean + haze * 0.5) * 0.22;
  const climateGain = clamp(0.76 + coolBonus + moistureBonus, 0.6, 1.35);

  const densityGain = smoothstep(ICE_HALO_MIN_AIR_DENSITY, 0.55, density);
  const elevFade = smoothstep(-0.04, 0.09, sunElevSin);
  const sunVisGain = smoothstep(ICE_HALO_MIN_SUN_VIS, 0.32, sunVisible);

  return clamp(altGain * climateGain * densityGain * elevFade * sunVisGain, 0, 1);
}

/**
 * Computes horizontal twin sundog (parhelia) strength: brightest at low-to-mid solar elevation
 * (plate crystals oriented horizontally) and fading smoothly toward solar zenith.
 */
export function computeSundogStrength(haloStrength: number, sunElevSin: number): number {
  if (haloStrength <= 0.005) return 0;
  const lowRise = smoothstep(-0.02, 0.1, sunElevSin);
  const zenithFade = 1 - smoothstep(0.48, 0.78, sunElevSin);
  return clamp(haloStrength * lowRise * zenithFade * 1.15, 0, 1);
}

/**
 * Physical parhelion angular cosine shifts outward slightly from 22 deg as solar elevation rises:
 * ~22.0 deg near horizon -> ~24.8 deg at ~45 deg elevation.
 */
export function computeParhelionCos(sunElevSin: number): number {
  const s = clamp(sunElevSin, 0, 0.85);
  const angleRad = (ICE_HALO_DEG * Math.PI) / 180 + 0.085 * s * s;
  return Math.cos(angleRad);
}

/**
 * Evaluates fast-skip conditions and packs `IceHaloUniforms` (`96 B`) into `out` with zero
 * heap allocations. Mutates `resultOut` in place and returns it.
 */
export function packIceHaloUniformsInto(
  out: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<IceHaloViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  scratch: IceHaloPackScratch,
  override: IceHaloDebugOverride | null,
  resultOut: {
    skip: boolean;
    reason: IceHaloSkipReason;
    haloStrength: number;
    sundogStrength: number;
    sunVisible: number;
    dotFwd: number;
  },
  cylinderSources: boolean,
): IceHaloPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.haloStrength = 0;
  resultOut.sundogStrength = 0;
  resultOut.sunVisible = 0;
  resultOut.dotFwd = 0;

  if (!out || out.length < ICE_HALO_UNIFORM_FLOATS || !ring || !view) {
    return resultOut;
  }
  if (isWreckedRing(ring)) {
    resultOut.reason = 'wrecked';
    return resultOut;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= ICE_HALO_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = Number.isFinite(view.pitch) ? view.pitch : 0;
  const fovRad = clamp(Number.isFinite(view.fovRad) ? view.fovRad : 1.0472, 0.25, 2.4);

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Left-handed Arcward camera basis (`packages/render/src/frame/camera.ts`):
  // forward = (cp*cy, cp*sy, sp), right = (-sy, cy, 0) so +u is screen-right at yaw = 0.
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  // Closed O'Neill cylinders: skip when enclosed (no sky window bands or artificial axial light)
  // or when looking into solid end-caps / downward into interior land.
  if (isCappedCylinder(ring)) {
    const hasWindowBands = windowBandPairCount(ring) > 0;
    if (!hasWindowBands || ring.light?.kind === 'artificial' || Math.abs(fy) > 0.72 || fz < -0.15) {
      resultOut.reason = 'cylinder-enclosed';
      return resultOut;
    }
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  let sx: number;
  let syDir: number;
  let sz: number;
  let sunVis: number;

  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz);
    if (Number.isFinite(len) && len > 1e-6) {
      sx = ox / len;
      syDir = oy / len;
      sz = oz / len;
    } else {
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
  } else {
    const camS = wrapIceHaloAbsS(view, ring.circumferenceM);
    const camU = Number.isFinite(view.u) ? view.u : 0;
    frameLightAtInto(ring, camS, camU, safeTime, scratch.light, cylinderSources);
    sx = scratch.light.sunDirLocal[0];
    syDir = scratch.light.sunDirLocal[1];
    sz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(sx, syDir, sz);
    if (Number.isFinite(len) && len > 1e-6) {
      sx /= len;
      syDir /= len;
      sz /= len;
    } else {
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override?.sunVisible ?? scratch.light.sunVisible, 0, 1);
  }

  resultOut.sunVisible = sunVis;
  if (sunVis <= ICE_HALO_MIN_SUN_VIS) {
    resultOut.reason = 'night';
    return resultOut;
  }

  if (sz <= -0.04) {
    resultOut.reason = 'below-horizon';
    return resultOut;
  }

  const dotFwd = fx * sx + fy * syDir + fz * sz;
  resultOut.dotFwd = dotFwd;
  if (dotFwd <= ICE_HALO_MIN_DOT_FWD) {
    resultOut.reason = 'behind-camera';
    return resultOut;
  }

  const haloStrength =
    override?.haloStrength !== undefined
      ? clamp(override.haloStrength, 0, 1)
      : computeIceHaloStrength(ring, view.h, sunVis, sz);
  const sundogStrength =
    override?.sundogStrength !== undefined
      ? clamp(override.sundogStrength, 0, 1)
      : computeSundogStrength(haloStrength, sz);

  if (haloStrength <= 0.004 && sundogStrength <= 0.004) {
    resultOut.reason = 'night';
    return resultOut;
  }

  const parhelionCos = computeParhelionCos(sz);
  const tanHalfFovY = Math.tan(fovRad * 0.5);
  const aspect = width / height;

  // Star tint warmed gently near the horizon (sunrise/sunset copper-gold scattering).
  const baseR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.2, 1.5);
  const baseG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.96, 0.2, 1.5);
  const baseB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.9, 0.2, 1.5);
  const lowSunWarmth = 1 - smoothstep(0.05, 0.38, sz);
  const sunR = baseR * (1.0 + 0.14 * lowSunWarmth);
  const sunG = baseG * (1.0 - 0.12 * lowSunWarmth);
  const sunB = baseB * (1.0 - 0.28 * lowSunWarmth);

  // vec4[0]: camForward + tanHalfFovY
  out[0] = fx;
  out[1] = fy;
  out[2] = fz;
  out[3] = tanHalfFovY;

  // vec4[1]: camRight + aspect
  out[4] = rx;
  out[5] = ry;
  out[6] = rz;
  out[7] = aspect;

  const wrappedTime = floorMod(safeTime, 3600);
  // vec4[2]: camUp + frozen timeS under reducedMotion
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = reducedMotion ? 0 : wrappedTime === 0 ? 0 : wrappedTime;

  // vec4[3]: sunDir + sunVis
  out[12] = sx;
  out[13] = syDir;
  out[14] = sz;
  out[15] = sunVis;

  // vec4[4]: haloStrength, sundogStrength, parhelionCos, reducedMotionFlag
  out[16] = haloStrength;
  out[17] = sundogStrength;
  out[18] = parhelionCos;
  out[19] = reducedMotion ? 1 : 0;

  // vec4[5]: sunTintRGB + WCAG-calm maxHdrCap
  out[20] = sunR;
  out[21] = sunG;
  out[22] = sunB;
  out[23] = ICE_HALO_MAX_HDR_CAP;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.haloStrength = haloStrength;
  resultOut.sundogStrength = sundogStrength;
  return resultOut;
}
