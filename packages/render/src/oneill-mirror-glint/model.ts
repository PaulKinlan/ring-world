// Pure CPU fast-skip gates, Option B band normalization, left-handed Arcward camera basis, and uniform packing.
import { absS, floorMod, type RingSpec, type ViewState } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { ringFraction } from '../frame/view.ts';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  ONEILL_MIRROR_GLINT_MAX_HDR,
  ONEILL_MIRROR_GLINT_MIN_SUN_ELEV_RAD,
  ONEILL_MIRROR_GLINT_UNIFORM_FLOATS,
  type OneillMirrorGlintDebugOverride,
  type OneillMirrorGlintSkipReason,
} from './types.ts';

export interface OneillMirrorGlintScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: OneillMirrorGlintPackResult;
}

export function createOneillMirrorGlintScratch(): OneillMirrorGlintScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      bandPairs: 0,
      sunElevRad: 0,
      strength: 0,
    },
  };
}

export interface OneillMirrorGlintPackResult {
  readonly active: boolean;
  readonly reason: OneillMirrorGlintSkipReason;
  readonly bandPairs: number;
  readonly sunElevRad: number;
  readonly strength: number;
}

interface MutableOneillMirrorGlintPackResult {
  active: boolean;
  reason: OneillMirrorGlintSkipReason;
  bandPairs: number;
  sunElevRad: number;
  strength: number;
}

function setPackResult(
  scratch: OneillMirrorGlintScratch,
  active: boolean,
  reason: OneillMirrorGlintSkipReason,
  bandPairs = 0,
  sunElevRad = 0,
  strength = 0,
): OneillMirrorGlintPackResult {
  const r = scratch.result as MutableOneillMirrorGlintPackResult;
  r.active = active;
  r.reason = reason;
  r.bandPairs = bandPairs;
  r.sunElevRad = sunElevRad;
  r.strength = strength;
  return r;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepMG(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function mixSeedPhase(seed: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Pure Option B transparent window-strip mask matching `oneill-mirror-glint.wgsl`'s `mgWindowMask` verbatim:
 * - Strictly `0.0` across ALL land strips (`ph in [0.0, 0.515]`) and retaining lips (`ph >= 0.985`).
 * - Positive inside the open 60° glass window strips (`ph in (0.515, 0.985)`), peaking across `[0.555, 0.945]`.
 */
export function oneillMirrorWindowMask(sNorm: number, bandPairs: number): number {
  if (!(bandPairs >= 1)) return 0;
  const ph = floorMod(sNorm * bandPairs, 1);
  return smoothstepMG(0.515, 0.555, ph) * (1 - smoothstepMG(0.945, 0.985, ph));
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & Option B cylinder setup packer (`out.length >= 32`).
 * - Open rings (`ends !== 'caps'`), Option A solid cylinders (`bands <= 1`), `wrecked`, night
 *   (`sunElevRad <= 0.02`), zero-viewport, and disabled overrides return `active: false` (`0` GPU draws).
 * - Normalizes both even (`bands = 6`) and odd (`bands = 3`) Option B cylinders -> `3L + 3W` via `windowBandPairCount`.
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packOneillMirrorGlintInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: OneillMirrorGlintDebugOverride | null,
  scratch: OneillMirrorGlintScratch,
  out: Float32Array,
): OneillMirrorGlintPackResult {
  if (!ring || typeof ring !== 'object') {
    return setPackResult(scratch, false, 'uninitialized');
  }
  if (!isCappedCylinder(ring)) {
    return setPackResult(scratch, false, 'open-ring');
  }
  const bandPairs = windowBandPairCount(ring);
  if (bandPairs < 1) {
    return setPackResult(scratch, false, 'option-a');
  }
  if (isWreckedRing(ring)) {
    return setPackResult(scratch, false, 'wrecked', bandPairs);
  }
  if (
    !Number.isFinite(ring.radiusM) ||
    !(ring.radiusM > 0) ||
    !Number.isFinite(ring.circumferenceM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(view.fovRad > 0) ||
    !Number.isFinite(timeS)
  ) {
    return setPackResult(scratch, false, 'invalid-view', bandPairs);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return setPackResult(scratch, false, 'zero-viewport', bandPairs);
  }

  const rawAbsS = absS(view);
  const camAbsS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, ring.circumferenceM) : 0;
  lightAtInto(ring, camAbsS, view.u, timeS, scratch.light);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 0);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 1);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const nsdz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 1;
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 1));
  const skyLight = clamp01(finiteOr(scratch.light.skyLight, 1));

  // Inside an O'Neill cylinder illuminated by 45° mirrors, sunVisible / skyLight reflects live mirror opening.
  const rawSunElev = Math.asin(nsdz);
  const computedSunElev =
    sunVis > 0.05 || skyLight > 0.08 ? Math.max(rawSunElev, skyLight * 0.65) : -0.1;
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  if (sunElevRad <= ONEILL_MIRROR_GLINT_MIN_SUN_ELEV_RAD) {
    return setPackResult(scratch, false, 'night', bandPairs, sunElevRad);
  }

  const elevGate = smoothstepMG(ONEILL_MIRROR_GLINT_MIN_SUN_ELEV_RAD, 0.22, sunElevRad);
  const visGate = override?.sunElevRad !== undefined ? 1 : Math.max(sunVis, skyLight * 0.85);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(elevGate * visGate * strengthScale);

  if (strength <= 1e-4) {
    return setPackResult(scratch, false, 'disabled', bandPairs, sunElevRad);
  }

  const safeH = clampSkyBasinHeightM(ring, view.u, view.h);
  const radiusM = ring.radiusM;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 1;
  const camSNorm = ringFraction(view.ts0, view.s, ring.circumferenceM);
  const eh = (Number.isFinite(safeH) ? safeH : 0) / radiusM;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / radiusM;
  const rOverHalfW = radiusM / halfW;
  const u0Norm = view.u / halfW;

  // Left-handed Arcward camera basis matching packages/render/src/frame/camera.ts verbatim:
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

  const safeFov = Math.max(0.2, Math.min(2.6, view.fovRad));
  const tanHalfY = Math.tan(safeFov * 0.5);
  const tanHalfX = tanHalfY * (widthPx / heightPx);

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= ONEILL_MIRROR_GLINT_UNIFORM_FLOATS) {
    // camFwd: xyz, tanHalfY
    out[0] = fx;
    out[1] = fy;
    out[2] = fz;
    out[3] = tanHalfY;
    // camRight: xyz, tanHalfX
    out[4] = rx;
    out[5] = ry;
    out[6] = rz;
    out[7] = tanHalfX;
    // camUp: xyz, maxHdr (0.24)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = ONEILL_MIRROR_GLINT_MAX_HDR;
    // cyl0: rc, cCyl, u0Norm, halfWOverR
    out[12] = rc;
    out[13] = cCyl;
    out[14] = u0Norm;
    out[15] = halfWOverR;
    // cyl1: rOverHalfW, camSNorm, bandPairs, strength
    out[16] = rOverHalfW;
    out[17] = camSNorm;
    out[18] = bandPairs;
    out[19] = strength;
    // mirrorCol: warm solar-gold specular mirror sheen RGB, sunElevRad
    out[20] = 1.0;
    out[21] = 0.91;
    out[22] = 0.72;
    out[23] = sunElevRad;
    // mullionCol: crisp pearl-silver structural truss-bay highlight RGB, bayCount (18)
    out[24] = 0.88;
    out[25] = 0.94;
    out[26] = 1.0;
    out[27] = 18.0;
    // anim0: animTimeS (0 when reducedMotion), seedPhase, reducedMotionFlag, reserved
    out[28] = animTimeS;
    out[29] = seedPhase;
    out[30] = reducedMotion ? 1 : 0;
    out[31] = 0;
  }

  return setPackResult(scratch, true, 'active', bandPairs, sunElevRad, strength);
}
