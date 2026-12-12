// Pure zero-allocation CPU fast-skip gates, dual-habitat placement (open-ring & O'Neill Option A/B),
// analytic O(1) Option B barrel window mask, CPU frustum cull, and 144 B uniform packer for
// `?flags=builders-gate` (M6 Builders' Inter-Ring Jump Gate & Wormhole Portal).
import { absS, floorMod, type RingPos, type RingSpec, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  BUILDERS_GATE_DEFAULT_RADIUS_RAD,
  BUILDERS_GATE_MAX_HDR,
  BUILDERS_GATE_OUTER_MULT,
  BUILDERS_GATE_UNDERGROUND_H_M,
  BUILDERS_GATE_UNIFORM_FLOATS,
  type BuildersGateHabitatMode,
  type BuildersGateSkipReason,
  type BuildersGateState,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

export interface BuildersGateScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export function createBuildersGateScratch(): BuildersGateScratch {
  return { light: createLightSample() };
}

export interface BuildersGatePackResult {
  active: boolean;
  reason: BuildersGateSkipReason;
  mode: BuildersGateHabitatMode | null;
  bandPairs: number;
  charge: number;
  jumpProgress: number;
  gateDirX: number;
  gateDirY: number;
  gateDirZ: number;
  angularRadiusRad: number;
  cosOuterCutoff: number;
}

export function createBuildersGatePackResult(): BuildersGatePackResult {
  return {
    active: false,
    reason: 'uninitialized',
    mode: null,
    bandPairs: 0,
    charge: 0,
    jumpProgress: 0,
    gateDirX: 1,
    gateDirY: 0,
    gateDirZ: 0,
    angularRadiusRad: BUILDERS_GATE_DEFAULT_RADIUS_RAD,
    cosOuterCutoff: 0.95,
  };
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function smoothstepBG(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashSeedUnit(seed: bigint, salt: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ salt) * 0xbf58476d1ce4e5b9n);
  return Number(mixed & 0xffffffn) / 0x1000000;
}

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/**
 * Returns the Option B `(land + window)` strip-pair count for a closed O'Neill cylinder,
 * normalizing omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'`
 * to `3` pairs (`0` for Option A `bands <= 1` or open rings).
 */
export function buildersGateOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    (rawBands === undefined || (typeof rawBands === 'number' && !Number.isFinite(rawBands))) &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

/** Multi-tile wrap-safe Option B glass skylight bay predicate (`absS(pos)` + `0.015` seam margin). */
export function isBuildersGatePosInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = buildersGateOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (circM <= 0) return false;
  const totalS = absS(pos);
  if (!Number.isFinite(totalS)) return false;
  const sNorm = floorMod(totalS, circM) / circM;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/**
 * Classifies habitat mode for `BuildersGatePass`, normalizing O'Neill Option B even `6`, odd `3`,
 * and defaulted omitted/non-finite `bands` on `oneill-banded-v1` via `buildersGateOneillBandPairCount`.
 */
export function resolveBuildersGateHabitatMode(ring: RingSpec | null | undefined): {
  readonly mode: BuildersGateHabitatMode;
  readonly bandPairs: number;
} {
  if (!ring || !isCappedCylinder(ring)) {
    return { mode: 'open-ring', bandPairs: 0 };
  }
  const bandPairs = buildersGateOneillBandPairCount(ring);
  return bandPairs > 0
    ? { mode: 'oneill-option-b', bandPairs }
    : { mode: 'oneill-option-a', bandPairs: 0 };
}

/**
 * Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask matching `builders-gate.wgsl`
 * verbatim. Returns `0` on solid Land Strips & opaque end-cap discs, smoothly feathering to `1`
 * across translucent Glass Window Strips.
 */
export function buildersGateWindowMask(
  rayX: number,
  rayY: number,
  rayZ: number,
  u0OverR: number,
  rc: number,
  halfWOverR: number,
  camSNorm: number,
  bandPairs: number,
): number {
  if (
    !Number.isFinite(rayX) ||
    !Number.isFinite(rayY) ||
    !Number.isFinite(rayZ) ||
    !Number.isFinite(u0OverR) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(halfWOverR) ||
    !Number.isFinite(camSNorm) ||
    !(bandPairs >= 1) ||
    !(halfWOverR > 0)
  ) {
    return 0;
  }

  const a = rayX * rayX + rayZ * rayZ;
  if (!(a > 1e-8)) return 0;
  const b = -rc * rayZ;
  const c = rc * rc - 1;
  const disc = b * b - a * c;
  if (!(disc > 0)) return 0;
  const tBarrel = (-b + Math.sqrt(disc)) / a;
  if (!(tBarrel > 0)) return 0;

  const hitY = u0OverR + tBarrel * rayY;
  const absHitY = Math.abs(hitY);
  if (absHitY >= halfWOverR) return 0;

  const hitX = tBarrel * rayX;
  const hitZ = -rc + tBarrel * rayZ;
  const dTheta = Math.atan2(hitX, -hitZ);
  const sNorm = floorMod(camSNorm + dTheta * INV_TWO_PI, 1);
  const bandPhase = floorMod(sNorm * bandPairs, 1);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) return 0;

  const winIn = smoothstepBG(0.508, 0.532, bandPhase);
  const winOut = 1 - smoothstepBG(0.968, 0.992, bandPhase);
  const capEdge = 1 - smoothstepBG(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0, 1);
}

function setSkipped(
  res: BuildersGatePackResult,
  reason: BuildersGateSkipReason,
  mode: BuildersGateHabitatMode | null,
  bandPairs: number,
): BuildersGatePackResult {
  res.active = false;
  res.reason = reason;
  res.mode = mode;
  res.bandPairs = bandPairs;
  res.charge = 0;
  res.jumpProgress = 0;
  return res;
}

/**
 * Pure zero-allocation uniform packer & CPU frustum culler for `BuildersGatePass` (`out.length >= 36`).
 */
export function packBuildersGateInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  state: BuildersGateState | null,
  scratch: BuildersGateScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: BuildersGatePackResult,
): BuildersGatePackResult {
  const res = resultOut ?? createBuildersGatePackResult();

  if (!ring || typeof ring !== 'object') {
    return setSkipped(res, 'uninitialized', null, 0);
  }
  if (state?.enabled === false) {
    const hab = resolveBuildersGateHabitatMode(ring);
    return setSkipped(res, 'disabled', hab.mode, hab.bandPairs);
  }

  const hab = resolveBuildersGateHabitatMode(ring);

  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return setSkipped(res, 'zero-viewport', hab.mode, hab.bandPairs);
  }

  if (
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0)
  ) {
    return setSkipped(res, 'invalid-view', hab.mode, hab.bandPairs);
  }

  const jumpProgress = clamp(finiteOr(state?.jumpProgress, 0), 0, 1);

  // Underground fast-skip unless actively inside an inter-ring jump transition.
  if (view.h < BUILDERS_GATE_UNDERGROUND_H_M && jumpProgress <= 0.01) {
    return setSkipped(res, 'underground', hab.mode, hab.bandPairs);
  }

  const charge = clamp(finiteOr(state?.charge, 0.48), 0, 1);
  if (charge <= 0.005 && jumpProgress <= 0.005) {
    return setSkipped(res, 'disabled', hab.mode, hab.bandPairs);
  }

  // Left-handed Arcward camera basis matching packages/render/src/frame/camera.ts verbatim.
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const safeFov = clamp(view.fovRad, 0.2, 2.6);
  const aspect = clamp(widthPx / heightPx, 0.25, 4.0);
  const tanHalfY = Math.tan(safeFov * 0.5);
  const tanHalfX = tanHalfY * aspect;

  const rawAbsS = absS(view);
  const camAbsS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, ring.circumferenceM) : 0;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sunX = finiteOr(scratch.light.sunDirLocal[0], 0);
  const sunY = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sunZ = finiteOr(scratch.light.sunDirLocal[2], 1);

  const seedAz = hashSeedUnit(ring.seed, 0x9e3779b97f4a7c15n);
  const seedEl = hashSeedUnit(ring.seed, 0x2545f4914f6cdd1dn);
  const seedPhase = seedAz * TWO_PI;

  // Resolve unit gate direction `(gx, gy, gz)` in local `(s, u, h)` camera basis.
  let gx = 1;
  let gy = 0;
  let gz = 0;
  const explicitDir = state?.gateDir;
  if (
    explicitDir &&
    Number.isFinite(explicitDir[0]) &&
    Number.isFinite(explicitDir[1]) &&
    Number.isFinite(explicitDir[2])
  ) {
    const len = Math.hypot(explicitDir[0], explicitDir[1], explicitDir[2]);
    if (len > 1e-6) {
      gx = explicitDir[0] / len;
      gy = explicitDir[1] / len;
      gz = explicitDir[2] / len;
    }
  } else if (hab.mode === 'open-ring') {
    // Open Ringworld: anchored high above the spinward rim-port corridor, offset from the sun.
    let azRad = seedAz * TWO_PI;
    const elRad = 0.24 + seedEl * 0.16;
    const cEl = Math.cos(elRad);
    const sEl = Math.sin(elRad);
    gx = cEl * Math.cos(azRad);
    gy = cEl * Math.sin(azRad);
    gz = sEl;
    // Keep the Builders' Gate cleanly separated from the solar disc (>= ~16 deg).
    const sunDot = gx * sunX + gy * sunY + gz * sunZ;
    if (sunDot > 0.96) {
      azRad += 0.42;
      gx = cEl * Math.cos(azRad);
      gy = cEl * Math.sin(azRad);
    }
  } else {
    // O'Neill Cylinder: anchored along the axial zero-g docking hub end-cap bearing (`±u`).
    const endSign = seedAz >= 0.5 ? 1 : -1;
    const elRad = 0.28 + seedEl * 0.14;
    const yawJitter = (seedAz - 0.5) * 0.22;
    const cEl = Math.cos(elRad);
    gx = cEl * Math.sin(yawJitter);
    gy = endSign * cEl * Math.cos(yawJitter);
    gz = Math.sin(elRad);
  }

  // Smooth C1 Hermite inter-ring jump dilation expands angular aperture gracefully.
  const jumpSmooth = jumpProgress * jumpProgress * (3 - 2 * jumpProgress);
  const baseRadiusRad = clamp(
    finiteOr(state?.angularRadiusRad, BUILDERS_GATE_DEFAULT_RADIUS_RAD),
    0.02,
    0.35,
  );
  const angularRadiusRad = clamp(baseRadiusRad * (1 + 2.4 * jumpSmooth), 0.02, 0.85);
  const outerAngleRad = Math.min(Math.PI * 0.49, angularRadiusRad * BUILDERS_GATE_OUTER_MULT);
  const cosOuterCutoff = Math.cos(outerAngleRad);

  // Exact CPU frustum cull: skip 0 draws when gate + lensing halo sits outside the viewport cone.
  const halfDiagFov = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  const frustumLimit = halfDiagFov + outerAngleRad + 0.03;
  const cosCenter = fx * gx + fy * gy + fz * gz;
  if (frustumLimit < Math.PI && cosCenter < Math.cos(frustumLimit)) {
    res.gateDirX = gx;
    res.gateDirY = gy;
    res.gateDirZ = gz;
    res.angularRadiusRad = angularRadiusRad;
    res.cosOuterCutoff = cosOuterCutoff;
    return setSkipped(res, 'behind-camera', hab.mode, hab.bandPairs);
  }

  // Orthonormal tangent frame `(tx, ty, tz)` and `(bx, by, bz)` around `gateDir`.
  const refX = Math.abs(gz) < 0.92 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(gz) < 0.92 ? 1 : 0;
  let tx = gy * refZ - gz * refY;
  let ty = gz * refX - gx * refZ;
  let tz = gx * refY - gy * refX;
  const tLen = Math.hypot(tx, ty, tz);
  if (tLen > 1e-6) {
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;
  } else {
    tx = 1;
    ty = 0;
    tz = 0;
  }
  const bx = gy * tz - gz * ty;
  const by = gz * tx - gx * tz;
  const bz = gx * ty - gy * tx;

  const effectiveReducedMotion = state?.reducedMotion ?? reducedMotion;
  const rawAnimTimeS =
    state?.timeS !== undefined && Number.isFinite(state.timeS) ? state.timeS : lightTimeS;
  // Exact 0-byte freeze under reducedMotion: phase locks to 0.0 and reducedFlag = 1.0.
  const animTimeS = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const reducedFlag = effectiveReducedMotion ? 1 : 0;

  // Destination star tint (explicit override or complementary ring-seeded star hue).
  let dstR = 0.58;
  let dstG = 0.86;
  let dstB = 1.0;
  const explicitRgb = state?.targetStarRgb;
  if (
    explicitRgb &&
    Number.isFinite(explicitRgb[0]) &&
    Number.isFinite(explicitRgb[1]) &&
    Number.isFinite(explicitRgb[2])
  ) {
    dstR = clamp(explicitRgb[0], 0.15, 1.4);
    dstG = clamp(explicitRgb[1], 0.15, 1.4);
    dstB = clamp(explicitRgb[2], 0.15, 1.4);
  } else {
    const srcRgb = ring.star?.colorRGB;
    const sr = clamp(finiteOr(srcRgb?.[0], 1.0), 0.2, 1.4);
    const sg = clamp(finiteOr(srcRgb?.[1], 0.95), 0.2, 1.4);
    const sb = clamp(finiteOr(srcRgb?.[2], 0.85), 0.2, 1.4);
    // Warm-star rings open onto cool sapphire-cyan systems; cool-star rings open onto amber-gold.
    if (sr >= sb) {
      dstR = 0.52 + 0.25 * seedEl;
      dstG = 0.84 + 0.14 * seedAz;
      dstB = 1.0;
    } else {
      dstR = 1.0;
      dstG = 0.78 + 0.16 * seedEl;
      dstB = 0.48 + 0.22 * seedAz;
    }
    // Subtle coupling with local star green channel to keep hue harmonious.
    dstG = clamp(dstG * (0.85 + 0.15 * sg), 0.2, 1.2);
  }

  const radiusM = ring.circumferenceM * INV_TWO_PI;
  const invR = radiusM > 1e-3 ? 1 / radiusM : 0;
  const clampedH = clampSkyBasinHeightM(ring, view.u, view.h);
  const rc = clamp((radiusM - clampedH) * invR, 0.001, 0.9999);
  const u0OverR = view.u * invR;
  const halfWOverR = ring.widthM * 0.5 * invR;
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);
  // Above 65% cylinder radius or above rim wall, camera is in orbital/exterior space (no barrel mask).
  const isExterior = hab.mode === 'oneill-option-b' && view.h > radiusM * 0.65 ? 1 : 0;

  if (out.length >= BUILDERS_GATE_UNIFORM_FLOATS) {
    // [0..3] camFwd: xyz, tanHalfY
    out[0] = fx;
    out[1] = fy;
    out[2] = fz;
    out[3] = tanHalfY;
    // [4..7] camRight: xyz, tanHalfX
    out[4] = rx;
    out[5] = ry;
    out[6] = rz;
    out[7] = tanHalfX;
    // [8..11] camUp: xyz, cosOuterCutoff
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = cosOuterCutoff;
    // [12..15] gateDir: xyz, angularRadiusRad
    out[12] = gx;
    out[13] = gy;
    out[14] = gz;
    out[15] = angularRadiusRad;
    // [16..19] gateTangent: xyz, charge
    out[16] = tx;
    out[17] = ty;
    out[18] = tz;
    out[19] = charge;
    // [20..23] gateBitangent: xyz, jumpProgress
    out[20] = bx;
    out[21] = by;
    out[22] = bz;
    out[23] = jumpSmooth;
    // [24..27] params: animTimeS, seedPhase, maxHdr, reducedFlag
    out[24] = animTimeS;
    out[25] = seedPhase;
    out[26] = BUILDERS_GATE_MAX_HDR;
    out[27] = reducedFlag;
    // [28..31] targetStar: r, g, b, optionBBandPairs (0 = unmasked, >= 1 = Option B interior)
    out[28] = dstR;
    out[29] = dstG;
    out[30] = dstB;
    out[31] = hab.mode === 'oneill-option-b' && isExterior === 0 ? hab.bandPairs : 0;
    // [32..35] cyl: u0OverR, rc, halfWOverR, camSNorm
    out[32] = u0OverR;
    out[33] = rc;
    out[34] = halfWOverR;
    out[35] = camSNorm;
  }

  res.active = true;
  res.reason = 'active';
  res.mode = hab.mode;
  res.bandPairs = hab.bandPairs;
  res.charge = charge;
  res.jumpProgress = jumpProgress;
  res.gateDirX = gx;
  res.gateDirY = gy;
  res.gateDirZ = gz;
  res.angularRadiusRad = angularRadiusRad;
  res.cosOuterCutoff = cosOuterCutoff;
  return res;
}
