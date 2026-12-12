// Zero-allocation physics & uniform packer for M3 High-Altitude Pilot's Glory &
// Anti-Solar Cloud-Top Fogbow (`?flags=cloud-glories`).
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import {
  CLOUD_GLORIES_FOGBOW_RAD,
  CLOUD_GLORIES_HDR_CAP,
  CLOUD_GLORIES_MAX_CAM_H_M,
  CLOUD_GLORIES_MIN_CAM_H_M,
  type CloudGloriesDebugOverride,
  type CloudGloriesPackResult,
  type CloudGloriesScratch,
  cloudGloriesOneillBandPairCount,
  isCloudGloriesVacuum,
  resolveCloudGloriesAirDensity,
  resolveCloudGloriesHabitatMode,
} from './types.ts';

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return typeof cond === 'string' && cond.trim().toLowerCase() === 'wrecked';
}

/**
 * Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapCloudGloriesAbsS(
  pos: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsMod = floorMod(ts0, circumferenceM);
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const base = floorMod(tsMod * tileMod, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(base + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes camera local basis `(forward, right, up)` matching `packages/render/src/frame/camera.ts`
 * into `outBasis[0..8]` with zero allocations.
 */
export function fillCloudGloriesCameraBasisInto(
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
 * Evaluates Pilot's Glory & Fogbow visibility and writes `8 x vec4<f32>` (`32` floats / `128` bytes)
 * into `outUniforms` with zero per-frame allocations.
 */
export function packCloudGloriesInto(
  ring: RingSpec,
  view: ViewState,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  override: CloudGloriesDebugOverride | null,
  scratch: CloudGloriesScratch,
  outResult: CloudGloriesPackResult,
  outUniforms: Float32Array,
  cylinderSources: boolean,
): CloudGloriesPackResult {
  const habitatMode = resolveCloudGloriesHabitatMode(ring);
  const bandPairs = cloudGloriesOneillBandPairCount(ring);
  outResult.active = false;
  outResult.habitatMode = habitatMode;
  outResult.bandPairs = bandPairs;
  outResult.strength = 0;
  outResult.antiSolarDot = -1;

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
  if (isCloudGloriesVacuum(ring, override?.airDensity)) {
    outResult.skipReason = 'vacuum';
    return outResult;
  }

  const camH = Number.isFinite(view.h) ? view.h : 0;
  if (camH < CLOUD_GLORIES_MIN_CAM_H_M) {
    outResult.skipReason = 'underground';
    return outResult;
  }
  if (camH > CLOUD_GLORIES_MAX_CAM_H_M) {
    outResult.skipReason = 'space';
    return outResult;
  }

  const circM = ring.circumferenceM;
  const camS = wrapCloudGloriesAbsS(view, circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeViewTime = reducedMotion ? 0 : Number.isFinite(view.timeS) ? view.timeS : 0;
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

  // Pilot's Glory & cloud-top fogbow require a sunlit star above the horizon (anti-solar point below).
  if (sunZ <= 0.02 || sunVis <= 0.02) {
    outResult.skipReason = 'night';
    return outResult;
  }

  const antiX = -sunX;
  const antiY = -sunY;
  const antiZ = -sunZ;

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

  fillCloudGloriesCameraBasisInto(yaw, pitch, scratch.basis);
  const fx = scratch.basis[0] ?? 1;
  const fy = scratch.basis[1] ?? 0;
  const fz = scratch.basis[2] ?? 0;
  const rx = scratch.basis[3] ?? 0;
  const ry = scratch.basis[4] ?? 1;
  const rz = scratch.basis[5] ?? 0;
  const ux = scratch.basis[6] ?? 0;
  const uy = scratch.basis[7] ?? 0;
  const uz = scratch.basis[8] ?? 1;

  const antiDot = fx * antiX + fy * antiY + fz * antiZ;
  outResult.antiSolarDot = antiDot;

  // Strict frustum cone test: outer fogbow + margin (~0.80 rad) must intersect camera frustum!
  const maxVisibleAngle = halfDiagRad + CLOUD_GLORIES_FOGBOW_RAD + 0.14;
  if (maxVisibleAngle < Math.PI && antiDot < Math.cos(maxVisibleAngle)) {
    outResult.skipReason = 'looking-away';
    return outResult;
  }

  const airDensity = resolveCloudGloriesAirDensity(ring, override?.airDensity);
  const densityGain = smoothstep(0.05, 0.45, airDensity);
  // Peaks in high-altitude flight (120 m -> 5 km) and fades gently toward space.
  const altIn = smoothstep(25, 180, camH);
  const altOut = 1 - smoothstep(10_000, CLOUD_GLORIES_MAX_CAM_H_M, camH);
  const altWeight = Math.max(0.35, altIn) * altOut;
  const sunElevWeight = smoothstep(0.02, 0.24, sunZ);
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

  const rawAnim = reducedMotion || !Number.isFinite(timeS) ? 0 : floorMod(timeS, 3600);
  const animTimeS = rawAnim === 0 ? 0 : rawAnim;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 200 ? ring.radiusM : 3200;
  const camSNorm = Number.isFinite(circM) && circM > 0 ? floorMod(camS / circM, 1) : 0;
  const halfWidthM = Number.isFinite(ring.widthM) && ring.widthM > 200 ? ring.widthM * 0.5 : 20_000;
  const rc = clamp(1 - camH / radiusM, 0.05, 1.0);

  // Pack 8 x vec4<f32> = 32 floats = 128 bytes.
  // 0: camFwd (xyz, tanHalfY)
  outUniforms[0] = fx;
  outUniforms[1] = fy;
  outUniforms[2] = fz;
  outUniforms[3] = tanHalfY;
  // 1: camRight (xyz, tanHalfX)
  outUniforms[4] = rx;
  outUniforms[5] = ry;
  outUniforms[6] = rz;
  outUniforms[7] = tanHalfX;
  // 2: camUp (xyz, strength)
  outUniforms[8] = ux;
  outUniforms[9] = uy;
  outUniforms[10] = uz;
  outUniforms[11] = baseStrength;
  // 3: antiDir (xyz, hdrCap)
  outUniforms[12] = antiX;
  outUniforms[13] = antiY;
  outUniforms[14] = antiZ;
  outUniforms[15] = CLOUD_GLORIES_HDR_CAP;
  // 4: starEnv (starR, starG, starB, skyLight)
  outUniforms[16] = starR;
  outUniforms[17] = starG;
  outUniforms[18] = starB;
  outUniforms[19] = skyLight;
  // 5: motion (animTimeS, reducedMotion, altWeight, airDensity)
  outUniforms[20] = animTimeS;
  outUniforms[21] = reducedMotion ? 1 : 0;
  outUniforms[22] = altWeight;
  outUniforms[23] = airDensity;
  // 6: habitat (isOptionB, bandPairs, camSNorm, camHOverR)
  outUniforms[24] = habitatMode === 'oneill-option-b' ? 1 : 0;
  outUniforms[25] = bandPairs;
  outUniforms[26] = camSNorm;
  outUniforms[27] = camH / radiusM;
  // 7: cyl (u0OverR, rc, halfWOverR, pad)
  outUniforms[28] = camU / radiusM;
  outUniforms[29] = rc;
  outUniforms[30] = halfWidthM / radiusM;
  outUniforms[31] = 0;

  outResult.active = true;
  outResult.skipReason = 'ok';
  outResult.strength = baseStrength;
  return outResult;
}
