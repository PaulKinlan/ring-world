// Electric-blue twilight noctilucent mesospheric clouds model & uniform packing
// (`?flags=noctilucent`, order 266). Zero GPU API dependencies; zero per-frame heap allocations.
import { absS, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { SKY_PASS_ORDER } from '../sky/pass.ts';

export const NOCTILUCENT_FLAG = 'noctilucent';
export const NOCTILUCENT_PASS_ORDER = SKY_PASS_ORDER + 6; // 266: between sky-delighters (265) and ice-halo (267)
export const NOCTILUCENT_UNIFORM_FLOATS = 20; // 80 bytes (5 x vec4f)
export const NOCTILUCENT_UNIFORM_BYTES = NOCTILUCENT_UNIFORM_FLOATS * 4;

export const NOCTILUCENT_MIN_AIR_DENSITY = 0.02;
export const NOCTILUCENT_DAYLIGHT_SKIP_SUN_Z = 0.09;
export const NOCTILUCENT_NIGHT_SKIP_SUN_Z = -0.24;
export const NOCTILUCENT_MAX_HDR_CAP = 0.32;

export type NoctilucentSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'daylight'
  | 'deep-night'
  | 'cylinder-enclosed';

export interface NoctilucentViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface NoctilucentDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly intensity?: number;
}

export interface NoctilucentPackScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: {
    skip: boolean;
    reason: NoctilucentSkipReason;
    intensity: number;
    sunZ: number;
    eclipseMode: boolean;
  };
}

export interface NoctilucentPackResult {
  readonly skip: boolean;
  readonly reason: NoctilucentSkipReason;
  readonly intensity: number;
  readonly sunZ: number;
  readonly eclipseMode: boolean;
}

export function createNoctilucentPackScratch(): NoctilucentPackScratch {
  return {
    light: createLightSample(),
    result: {
      skip: true,
      reason: 'uninitialized',
      intensity: 0,
      sunZ: 0,
      eclipseMode: false,
    },
  };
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

function seedPhase01(seed: bigint | undefined): number {
  const s = typeof seed === 'bigint' ? seed : 0n;
  const mask = 0xffffffffn;
  const lo = Number(s & mask) | 0;
  const hi = Number((s >> 32n) & mask) | 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) | 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h / 4294967296;
}

/**
 * Twilight elevation bell for noctilucent mesospheric clouds (`sunDir.z` in `[-0.22, +0.08]`):
 * peaks during blue-hour dawn & deep dusk (`sunDir.z ~ -0.07`), strictly 0 in bright daylight
 * (`> 0.09`) and deep midnight (`< -0.24`).
 */
export function computeNoctilucentTwilightBell(sunZ: number): number {
  if (!Number.isFinite(sunZ)) return 0;
  if (sunZ > NOCTILUCENT_DAYLIGHT_SKIP_SUN_Z || sunZ < NOCTILUCENT_NIGHT_SKIP_SUN_Z) return 0;
  const riseFromNight = smoothstep(-0.22, -0.09, sunZ);
  const fadeToDay = 1 - smoothstep(-0.01, 0.08, sunZ);
  return clamp(riseFromNight * fadeToDay, 0, 1);
}

/**
 * Eclipse penumbra bell for shadow-square Ringworlds (`ring.light.kind === 'squares'`), where
 * the sun stays overhead while shadow-square penumbra dims `sunVisible` into `[0.04, 0.55]`.
 */
export function computeNoctilucentEclipseBell(sunVisible: number): number {
  if (!Number.isFinite(sunVisible) || sunVisible < 0.04 || sunVisible > 0.55) return 0;
  const riseFromUmbra = smoothstep(0.04, 0.16, sunVisible);
  const fadeToDay = 1 - smoothstep(0.32, 0.55, sunVisible);
  return clamp(riseFromUmbra * fadeToDay, 0, 1);
}

/**
 * Evaluates fast-skip conditions and packs `NoctilucentUniforms` (`80 B`) into `out` with zero
 * per-frame heap allocations. Mutates `resultOut` in place and returns it.
 */
export function packNoctilucentUniformsInto(
  out: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<NoctilucentViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  scratch: NoctilucentPackScratch,
  override: NoctilucentDebugOverride | null,
  resultOut?: {
    skip: boolean;
    reason: NoctilucentSkipReason;
    intensity: number;
    sunZ: number;
    eclipseMode?: boolean;
  },
): NoctilucentPackResult {
  const res = resultOut ?? scratch.result;
  res.skip = true;
  res.reason = 'uninitialized';
  res.intensity = 0;
  res.sunZ = 0;
  res.eclipseMode = false;

  if (!out || out.length < NOCTILUCENT_UNIFORM_FLOATS || !ring || !view) {
    return res as NoctilucentPackResult;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    res.reason = 'zero-viewport';
    return res as NoctilucentPackResult;
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= NOCTILUCENT_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res as NoctilucentPackResult;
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

  // Closed O'Neill cylinders: skip enclosed Option A (no numeric bands >= 2 or artificial light)
  // and solid end-cap / downward views; active on Option B windowed cylinders (`bands >= 2`).
  if (ring.ends === 'caps') {
    const hasWindowBands =
      typeof ring.bands === 'number' && Number.isFinite(ring.bands) && ring.bands >= 2;
    if (!hasWindowBands || ring.light?.kind === 'artificial' || Math.abs(fy) > 0.72 || fz < -0.15) {
      res.reason = 'cylinder-enclosed';
      return res as NoctilucentPackResult;
    }
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  let sx: number;
  let syDir: number;
  let sz: number;
  let sunVis: number;
  const hasExplicitSunDir = Boolean(override?.sunDir);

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
      sx = 1;
      syDir = 0;
      sz = -0.06;
    }
    sunVis = clamp(override.sunVisible ?? 0.25, 0, 1);
  } else {
    lightAtInto(ring, absS(view), view.u, safeTime, scratch.light);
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

  res.sunZ = sz;

  const isShadowSquares = !hasExplicitSunDir && ring.light?.kind === 'squares';
  let twilightBell: number;
  if (isShadowSquares) {
    if (sunVis > 0.55) {
      res.reason = 'daylight';
      return res as NoctilucentPackResult;
    }
    if (sunVis < 0.04) {
      res.reason = 'deep-night';
      return res as NoctilucentPackResult;
    }
    twilightBell = computeNoctilucentEclipseBell(sunVis);
  } else {
    if (sz > NOCTILUCENT_DAYLIGHT_SKIP_SUN_Z) {
      res.reason = 'daylight';
      return res as NoctilucentPackResult;
    }
    if (sz < NOCTILUCENT_NIGHT_SKIP_SUN_Z) {
      res.reason = 'deep-night';
      return res as NoctilucentPackResult;
    }
    twilightBell = computeNoctilucentTwilightBell(sz);
  }

  const densityGain = smoothstep(NOCTILUCENT_MIN_AIR_DENSITY, 0.5, airDensity);
  const moistureGain = 0.72 + 0.28 * smoothstep(0.05, 0.55, clamp(ring.oceanFraction ?? 0.3, 0, 1));
  const intensity =
    override?.intensity !== undefined
      ? clamp(override.intensity, 0, 1)
      : clamp(twilightBell * densityGain * moistureGain, 0, 1);

  if (intensity <= 0.004) {
    res.reason = sz >= 0 ? 'daylight' : 'deep-night';
    return res as NoctilucentPackResult;
  }

  const tanHalfFovY = Math.tan(fovRad * 0.5);
  const aspect = width / height;
  const seedPhase = seedPhase01(ring.seed);

  // Positive-wrapped time modulo 3600 so shader drift stays tightly bounded even for large negative timeS.
  const wrappedTime = reducedMotion ? 0 : ((safeTime % 3600) + 3600) % 3600;

  // Horizontal twilight azimuth unit vector (toward setting/rising sun; fallback +s when overhead).
  const horizLen = Math.hypot(sx, syDir);
  const azX = horizLen > 1e-4 ? sx / horizLen : 1;
  const azY = horizLen > 1e-4 ? syDir / horizLen : 0;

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
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = wrappedTime;

  // vec4[3]: twilightAzimuthXY, intensity, seedPhase
  out[12] = azX;
  out[13] = azY;
  out[14] = intensity;
  out[15] = seedPhase;

  // vec4[4]: sunZ, maxHdrCap (<= 0.32), reducedMotionFlag, eclipseModeFlag
  out[16] = sz;
  out[17] = NOCTILUCENT_MAX_HDR_CAP;
  out[18] = reducedMotion ? 1 : 0;
  out[19] = isShadowSquares ? 1 : 0;

  res.skip = false;
  res.reason = 'ok';
  res.intensity = intensity;
  res.eclipseMode = isShadowSquares;
  return res as NoctilucentPackResult;
}
