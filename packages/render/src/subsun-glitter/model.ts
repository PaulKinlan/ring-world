// Zero-allocation optical physics & uniform packer for M3 High-Altitude Ice-Cloud Subsun &
// Plate-Crystal Mirror Pillar (`?flags=subsun-glitter`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import {
  isSubsunGlitterVacuum,
  resolveSubsunGlitterAirDensity,
  resolveSubsunGlitterHabitatMode,
  SUBSUN_GLITTER_CONE_RAD,
  SUBSUN_GLITTER_HDR_CAP,
  SUBSUN_GLITTER_MAX_CAM_H_M,
  SUBSUN_GLITTER_MIN_CAM_H_M,
  SUBSUN_GLITTER_MIN_SUN_ELEV,
  type SubsunGlitterDebugOverride,
  type SubsunGlitterPackResult,
  type SubsunGlitterScratch,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe wrapped circumferential position `floorMod(ts0 * TILE_BASE_M + s, circM)`.
 * Keeps extreme tile indices (e.g. `ts0 = 1e305`) finite and wrapped in `[0, circM)` with `-0 -> 0`.
 */
export function wrapSubsunGlitterAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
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
 * Computes camera local basis `(forward, right, up)` matching `packages/render/src/frame/camera.ts`
 * into `outBasis[0..8]` with zero allocations.
 */
export function fillSubsunCameraBasisInto(
  yaw: number,
  pitch: number,
  outBasis: Float64Array,
): void {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);
  outBasis[0] = cp * cy;
  outBasis[1] = cp * sy;
  outBasis[2] = sp;
  outBasis[3] = -sy;
  outBasis[4] = cy;
  outBasis[5] = 0;
  outBasis[6] = -sp * cy;
  outBasis[7] = -sp * sy;
  outBasis[8] = cp;
}

const SHARED_LIGHT_SAMPLE = createLightSample();

/**
 * Evaluates below-horizon specular Subsun & Plate-Crystal Mirror Pillar visibility and writes
 * `8 x vec4<f32>` (`32` floats / `128` bytes) into `outUniforms` with zero per-frame allocations.
 */
export function packSubsunGlitterInto(
  ring: RingSpec,
  view: ViewState,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  override: SubsunGlitterDebugOverride | null,
  scratch: SubsunGlitterScratch,
  outResult: SubsunGlitterPackResult,
  outUniforms: Float32Array,
  cylinderSources: boolean,
): SubsunGlitterPackResult {
  const habitatMode = resolveSubsunGlitterHabitatMode(ring);
  const bandPairs = windowBandPairCount(ring);
  outResult.active = false;
  outResult.habitatMode = habitatMode;
  outResult.bandPairs = bandPairs;
  outResult.strength = 0;
  outResult.subsunDot = -1;

  if (!active) {
    outResult.skipReason = 'disabled';
    return outResult;
  }
  if (!(width >= 1) || !(height >= 1)) {
    outResult.skipReason = 'zero-viewport';
    return outResult;
  }
  if (isWreckedRing(ring)) {
    outResult.skipReason = 'wrecked';
    return outResult;
  }
  if (isSubsunGlitterVacuum(ring, override?.airDensity)) {
    outResult.skipReason = 'vacuum';
    return outResult;
  }

  const camH = Number.isFinite(view.h) ? view.h : 0;
  if (camH < SUBSUN_GLITTER_MIN_CAM_H_M) {
    outResult.skipReason = 'underground';
    return outResult;
  }
  if (camH > SUBSUN_GLITTER_MAX_CAM_H_M) {
    outResult.skipReason = 'space';
    return outResult;
  }

  const circM = ring.circumferenceM;
  const camS = wrapSubsunGlitterAbsS(view, circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeViewTime = Number.isFinite(view.timeS) ? view.timeS : 0;
  frameLightAtInto(ring, camS, camU, safeViewTime, SHARED_LIGHT_SAMPLE, cylinderSources);

  const rawSun = override?.sunDir ?? SHARED_LIGHT_SAMPLE.sunDirLocal;
  const sx = rawSun[0] ?? 0;
  const sy = rawSun[1] ?? 0;
  const sz = rawSun[2] ?? 1;
  const sLen = Math.hypot(sx, sy, sz);
  if (!(sLen > 1e-5)) {
    outResult.skipReason = 'night';
    return outResult;
  }
  const sunX = sx / sLen;
  const sunY = sy / sLen;
  const sunZ = sz / sLen;
  const sunVis =
    override?.sunVisible !== null &&
    override?.sunVisible !== undefined &&
    Number.isFinite(override.sunVisible)
      ? clamp(override.sunVisible, 0, 1)
      : clamp(SHARED_LIGHT_SAMPLE.sunVisible, 0, 1);

  if (sunZ <= SUBSUN_GLITTER_MIN_SUN_ELEV || sunVis <= 0.02) {
    outResult.skipReason = 'night';
    return outResult;
  }

  // Specular horizontal-plate reflection: same azimuth as star, mirrored below horizon (-abs(sunZ)).
  const subX = sunX;
  const subY = sunY;
  const subZ = -Math.abs(sunZ);

  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = Number.isFinite(view.pitch) ? view.pitch : 0;
  const fovRad =
    Number.isFinite(view.fovRad) && view.fovRad > 0.05 && view.fovRad < Math.PI
      ? view.fovRad
      : 1.15;
  const aspect = width / Math.max(1, height);
  const tanHalfY = Math.tan(fovRad * 0.5);
  const tanHalfX = tanHalfY * aspect;
  const halfDiagRad = Math.atan(Math.hypot(tanHalfX, tanHalfY));

  fillSubsunCameraBasisInto(yaw, pitch, scratch.basis);
  const fx = scratch.basis[0] ?? 1;
  const fy = scratch.basis[1] ?? 0;
  const fz = scratch.basis[2] ?? 0;
  const rx = scratch.basis[3] ?? 0;
  const ry = scratch.basis[4] ?? 1;
  const rz = scratch.basis[5] ?? 0;
  const ux = scratch.basis[6] ?? 0;
  const uy = scratch.basis[7] ?? 0;
  const uz = scratch.basis[8] ?? 1;

  const subDot = fx * subX + fy * subY + fz * subZ;
  outResult.subsunDot = subDot;

  const maxVisibleAngle = halfDiagRad + SUBSUN_GLITTER_CONE_RAD + 0.1;
  if (maxVisibleAngle < Math.PI && subDot < Math.cos(maxVisibleAngle)) {
    outResult.skipReason = 'looking-away';
    return outResult;
  }

  const airDensity = resolveSubsunGlitterAirDensity(ring, override?.airDensity);
  const densityGain = smoothstep(0.05, 0.42, airDensity);
  // Strongest in high-altitude ice-cloud flight (30 m -> 18 km), fading gracefully near exosphere.
  const altIn = smoothstep(30, 220, camH);
  const altOut = 1 - smoothstep(10_500, SUBSUN_GLITTER_MAX_CAM_H_M, camH);
  const altWeight = Math.max(0.35, altIn) * altOut;
  const sunElevWeight = smoothstep(SUBSUN_GLITTER_MIN_SUN_ELEV, 0.25, sunZ);
  const baseStrength =
    override?.strength !== null &&
    override?.strength !== undefined &&
    Number.isFinite(override.strength)
      ? clamp(override.strength, 0, 1.5)
      : sunVis * sunElevWeight * densityGain * altWeight;
  if (baseStrength <= 0.01) {
    outResult.skipReason = 'night';
    return outResult;
  }

  const skyLight =
    override?.skyLight !== null &&
    override?.skyLight !== undefined &&
    Number.isFinite(override.skyLight)
      ? clamp(override.skyLight, 0.06, 1.5)
      : clamp(SHARED_LIGHT_SAMPLE.skyLight, 0.06, 1.5);

  const starRgb = ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.72, 1.25) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.72, 1.25) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.72, 1.25) : 1;

  const wrappedTime = Number.isFinite(timeS) ? floorMod(timeS, 3600) : 0;
  const animTimeS = reducedMotion ? 0 : wrappedTime === 0 ? 0 : wrappedTime;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 200 ? ring.radiusM : 3200;
  const camSNorm = Number.isFinite(circM) && circM > 0 ? floorMod(camS / circM, 1) : 0;
  const halfWidthM = Number.isFinite(ring.widthM) && ring.widthM > 200 ? ring.widthM * 0.5 : 20_000;
  const rc = clamp(1 - camH / radiusM, 0.05, 1.0);

  // Pack 8 x vec4<f32> = 32 floats = 128 bytes.
  outUniforms[0] = fx;
  outUniforms[1] = fy;
  outUniforms[2] = fz;
  outUniforms[3] = tanHalfY;

  outUniforms[4] = rx;
  outUniforms[5] = ry;
  outUniforms[6] = rz;
  outUniforms[7] = tanHalfX;

  outUniforms[8] = ux;
  outUniforms[9] = uy;
  outUniforms[10] = uz;
  outUniforms[11] = baseStrength;

  outUniforms[12] = subX;
  outUniforms[13] = subY;
  outUniforms[14] = subZ;
  outUniforms[15] = SUBSUN_GLITTER_HDR_CAP;

  outUniforms[16] = starR;
  outUniforms[17] = starG;
  outUniforms[18] = starB;
  outUniforms[19] = skyLight;

  outUniforms[20] = animTimeS;
  outUniforms[21] = reducedMotion ? 1 : 0;
  outUniforms[22] = altWeight;
  outUniforms[23] = airDensity;

  outUniforms[24] = habitatMode === 'oneill-option-b' ? 1 : 0;
  outUniforms[25] = bandPairs;
  outUniforms[26] = camSNorm;
  outUniforms[27] = sunZ;

  outUniforms[28] = camU / radiusM;
  outUniforms[29] = rc;
  outUniforms[30] = halfWidthM / radiusM;
  outUniforms[31] = 0;

  outResult.active = true;
  outResult.skipReason = 'ok';
  outResult.strength = baseStrength;
  return outResult;
}
