// Aviation anti-solar cloud glory & concentric Mie diffraction corona math & uniform packing
// (`?flags=cloud-glory`, order 344). Zero GPU API dependencies; zero per-frame heap allocations.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';

/**
 * Overflow-safe wrapped along-ring coordinate in `[0, circM)` for `CloudGloryPass`.
 * Uses the exact `ts0 * TILE_BASE_M + s` fast path when finite and falls back to modular
 * `TILE_BASE_M` reduction so extreme tile indices (`ts0 = 1e305`) stay finite without NaN/Inf.
 */
export function wrapCloudGloryAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  const tilePart =
    Number.isFinite(tilesPerCirc) && tilesPerCirc > 0
      ? floorMod(ts0, tilesPerCirc) * TILE_BASE_M
      : floorMod(ts0, circM) * floorMod(TILE_BASE_M, circM);
  const wrapped = floorMod(tilePart + floorMod(s, circM), circM);
  return wrapped === 0 ? 0 : wrapped;
}

export const CLOUD_GLORY_FLAG = 'cloud-glory';
export const CLOUD_GLORY_PASS_ORDER = PASS_ORDER.clouds + 34; // 344: after sun-shafts (343), before avatars (349) / resolve
export const CLOUD_GLORY_UNIFORM_FLOATS = 20; // 80 bytes (5 x vec4f)
export const CLOUD_GLORY_UNIFORM_BYTES = CLOUD_GLORY_UNIFORM_FLOATS * 4;

export const CLOUD_GLORY_MIN_ALT_M = 120;
export const CLOUD_GLORY_MIN_AIR_DENSITY = 0.02;
export const CLOUD_GLORY_MIN_SUN_VIS = 0.15;
export const CLOUD_GLORY_MIN_SUN_Z = 0.05;
export const CLOUD_GLORY_MIN_DOT_FWD = 0.25;
export const CLOUD_GLORY_MAX_HDR_CAP = 0.3;
export const CLOUD_GLORY_OUTER_RADIUS_RAD = (12.5 * Math.PI) / 180;

export type CloudGlorySkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'low-altitude'
  | 'night'
  | 'below-horizon'
  | 'behind-camera'
  | 'off-screen';

export interface CloudGloryViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CloudGloryDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly strength?: number;
}

export interface CloudGloryPackScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export interface CloudGloryPackResult {
  readonly skip: boolean;
  readonly reason: CloudGlorySkipReason;
  readonly strength: number;
  readonly dotFwd: number;
  readonly antiNdcX: number;
  readonly antiNdcY: number;
}

export function createCloudGloryPackScratch(): CloudGloryPackScratch {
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
 * Computes physical anti-solar glory intensity from altitude AGL (> 120 m), atmospheric density,
 * moisture/haze, solar visibility, and solar elevation.
 */
export function computeCloudGloryStrength(
  ring: Readonly<RingSpec>,
  camH: number,
  sunVisible: number,
  sunZ: number,
): number {
  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (
    density <= CLOUD_GLORY_MIN_AIR_DENSITY ||
    !Number.isFinite(camH) ||
    camH <= CLOUD_GLORY_MIN_ALT_M ||
    sunVisible <= CLOUD_GLORY_MIN_SUN_VIS ||
    sunZ <= CLOUD_GLORY_MIN_SUN_Z
  ) {
    return 0;
  }

  const altGain = smoothstep(CLOUD_GLORY_MIN_ALT_M, 420, camH);
  const densityGain = smoothstep(CLOUD_GLORY_MIN_AIR_DENSITY, 0.5, density);
  const sunVisGain = smoothstep(CLOUD_GLORY_MIN_SUN_VIS, 0.45, sunVisible);
  const elevGain = smoothstep(CLOUD_GLORY_MIN_SUN_Z, 0.22, sunZ);
  const haze = clamp(ring.atmosphere?.haze ?? 0.3, 0, 1);
  const ocean = clamp(ring.oceanFraction ?? 0.3, 0, 1);
  const mistGain = 0.7 + 0.3 * smoothstep(0.05, 0.65, ocean + haze * 0.6);

  return clamp(altGain * densityGain * sunVisGain * elevGain * mistGain, 0, 1);
}

/**
 * Evaluates fast-skip conditions (altitude, airless, night, below-horizon, behind-camera, and
 * off-screen anti-solar projection) and packs `CloudGloryUniforms` (`80 B`) into `out` with zero
 * per-frame heap allocations. Mutates `resultOut` in place and returns it.
 */
export function packCloudGloryUniformsInto(
  out: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<CloudGloryViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  scratch: CloudGloryPackScratch,
  override: CloudGloryDebugOverride | null,
  resultOut: {
    skip: boolean;
    reason: CloudGlorySkipReason;
    strength: number;
    dotFwd: number;
    antiNdcX: number;
    antiNdcY: number;
  },
  cylinderSources: boolean,
): CloudGloryPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.strength = 0;
  resultOut.dotFwd = 0;
  resultOut.antiNdcX = 0;
  resultOut.antiNdcY = 0;

  if (!out || out.length < CLOUD_GLORY_UNIFORM_FLOATS || !ring || !view) {
    return resultOut;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= CLOUD_GLORY_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  if (!Number.isFinite(view.h) || view.h <= CLOUD_GLORY_MIN_ALT_M) {
    resultOut.reason = 'low-altitude';
    return resultOut;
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
    const camS = wrapCloudGloryAbsS(view, ring.circumferenceM);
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

  if (sunVis <= CLOUD_GLORY_MIN_SUN_VIS) {
    resultOut.reason = 'night';
    return resultOut;
  }

  if (sz <= CLOUD_GLORY_MIN_SUN_Z) {
    resultOut.reason = 'below-horizon';
    return resultOut;
  }

  // Left-handed Arcward camera basis (`packages/render/src/frame/camera.ts`):
  // forward = (cp*cy, cp*sy, sp), right = (-sy, cy, 0) so +u is screen-right at yaw = 0.
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = Number.isFinite(view.pitch) ? view.pitch : 0;
  const fovRad = clamp(Number.isFinite(view.fovRad) ? view.fovRad : 1.0472, 0.25, 2.4);

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  // Anti-solar unit vector points opposite the sun (downward onto lower mist/cloud tops/terrain).
  const asX = -sx;
  const asY = -syDir;
  const asZ = -sz;

  const dotFwd = fx * asX + fy * asY + fz * asZ;
  resultOut.dotFwd = dotFwd;
  if (dotFwd <= CLOUD_GLORY_MIN_DOT_FWD) {
    resultOut.reason = 'behind-camera';
    return resultOut;
  }

  const tanHalfFovY = Math.tan(fovRad * 0.5);
  const aspect = width / height;
  const antiRight = rx * asX + ry * asY + rz * asZ;
  const antiUp = ux * asX + uy * asY + uz * asZ;
  const antiNdcX = antiRight / (dotFwd * aspect * tanHalfFovY);
  const antiNdcY = antiUp / (dotFwd * tanHalfFovY);
  resultOut.antiNdcX = antiNdcX;
  resultOut.antiNdcY = antiNdcY;

  // Angular margin for the full 12.5-deg glory corona projected into NDC.
  const gloryMarginY = Math.tan(CLOUD_GLORY_OUTER_RADIUS_RAD) / (dotFwd * tanHalfFovY) + 0.06;
  const gloryMarginX = gloryMarginY / Math.max(aspect, 0.25) + 0.06;
  if (Math.abs(antiNdcX) > 1 + gloryMarginX || Math.abs(antiNdcY) > 1 + gloryMarginY) {
    resultOut.reason = 'off-screen';
    return resultOut;
  }

  const strength =
    override?.strength !== undefined
      ? clamp(override.strength, 0, 1)
      : computeCloudGloryStrength(ring, view.h, sunVis, sz);
  if (strength <= 0.004) {
    resultOut.reason = sz < 0.08 ? 'below-horizon' : 'low-altitude';
    return resultOut;
  }

  const baseR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.2, 1.5);
  const baseG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.96, 0.2, 1.5);
  const baseB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.9, 0.2, 1.5);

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

  // vec4[2]: camUp + frozen timeS under reducedMotion
  const wrappedTime = reducedMotion ? 0 : floorMod(safeTime, 3600);
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = wrappedTime === 0 ? 0 : wrappedTime;

  // vec4[3]: antiSunDir + gloryStrength
  out[12] = asX;
  out[13] = asY;
  out[14] = asZ;
  out[15] = strength;

  // vec4[4]: sunTintRGB + WCAG-calm max HDR cap (<= 0.30)
  out[16] = baseR;
  out[17] = baseG;
  out[18] = baseB;
  out[19] = CLOUD_GLORY_MAX_HDR_CAP;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.strength = strength;
  return resultOut;
}
