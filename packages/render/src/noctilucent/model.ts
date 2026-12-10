// Electric-blue twilight noctilucent mesospheric clouds model & uniform packing
// (`?flags=noctilucent`, order 266). Zero GPU API dependencies; zero per-frame heap allocations.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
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
}

export interface NoctilucentPackResult {
  readonly skip: boolean;
  readonly reason: NoctilucentSkipReason;
  readonly intensity: number;
  readonly sunZ: number;
}

export function createNoctilucentPackScratch(): NoctilucentPackScratch {
  return { light: createLightSample() };
}

function zeroNorm(v: number): number {
  return v === 0 ? 0 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe modular wrap of `(pos.ts0 * TILE_BASE_M + pos.s)` into `[0, circumferenceM)`.
 * Remains finite even at extreme tile indices (`ts0 = 1e305`) where `absS(pos)` overflows.
 */
export function wrapNoctilucentAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    !(typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0)
  ) {
    return 0;
  }
  const ts0 = pos.ts0;
  const s = pos.s;
  if (!Number.isFinite(ts0) || !Number.isFinite(s)) return 0;
  const tileRem = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const prod = ts0Mod * tileRem;
  let baseS: number;
  if (Number.isFinite(prod)) {
    baseS = floorMod(prod, circumferenceM);
  } else {
    let acc = 0;
    let a = ts0Mod;
    let b = TILE_BASE_M;
    while (b >= 1) {
      if (b % 2 >= 1) {
        acc = floorMod(acc + a, circumferenceM);
      }
      a = floorMod(a + a, circumferenceM);
      b = Math.floor(b / 2);
    }
    baseS = acc;
  }
  const wrapped = floorMod(baseS + floorMod(s, circumferenceM), circumferenceM);
  return Number.isFinite(wrapped) ? zeroNorm(wrapped) : 0;
}

function seedPhase01(seed: bigint | number | undefined): number {
  const s =
    typeof seed === 'bigint'
      ? seed
      : typeof seed === 'number' && Number.isFinite(seed)
        ? BigInt(Math.trunc(seed))
        : 0n;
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
  resultOut: {
    skip: boolean;
    reason: NoctilucentSkipReason;
    intensity: number;
    sunZ: number;
  },
): NoctilucentPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.intensity = 0;
  resultOut.sunZ = 0;

  if (!out || out.length < NOCTILUCENT_UNIFORM_FLOATS || !ring || !view) {
    return resultOut;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= NOCTILUCENT_MIN_AIR_DENSITY) {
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

  // Closed O'Neill cylinders: skip enclosed Option A (bands <= 1 or artificial light)
  // and solid end-cap / downward views; active on Option B windowed cylinders (even 6 / odd 3 -> 3L+3W).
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
    const wrappedS = wrapNoctilucentAbsS(view, ring.circumferenceM);
    const safeU = Number.isFinite(view.u) ? view.u : 0;
    const lightTimeS = reducedMotion ? 0 : safeTime;
    lightAtInto(ring, wrappedS, safeU, lightTimeS, scratch.light);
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

  resultOut.sunZ = sz;

  const isShadowSquares = !hasExplicitSunDir && ring.light?.kind === 'squares';
  let twilightBell: number;
  if (isShadowSquares) {
    if (sunVis > 0.55) {
      resultOut.reason = 'daylight';
      return resultOut;
    }
    if (sunVis < 0.04) {
      resultOut.reason = 'deep-night';
      return resultOut;
    }
    twilightBell = computeNoctilucentEclipseBell(sunVis);
  } else {
    if (sz > NOCTILUCENT_DAYLIGHT_SKIP_SUN_Z) {
      resultOut.reason = 'daylight';
      return resultOut;
    }
    if (sz < NOCTILUCENT_NIGHT_SKIP_SUN_Z) {
      resultOut.reason = 'deep-night';
      return resultOut;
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
    resultOut.reason = sz >= 0 ? 'daylight' : 'deep-night';
    return resultOut;
  }

  const tanHalfFovY = Math.tan(fovRad * 0.5);
  const aspect = width / height;
  const seedPhase = seedPhase01(ring.seed);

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
  out[8] = zeroNorm(ux);
  out[9] = zeroNorm(uy);
  out[10] = zeroNorm(uz);
  out[11] = reducedMotion ? 0 : zeroNorm(floorMod(safeTime, 3600));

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

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.intensity = intensity;
  return resultOut;
}
