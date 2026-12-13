// SOA uniform buffer packing, frustum culling, distance sorting, and f16 pre-sanitization for CavesLightingPass.
import type { FrameContext } from '@arcward/core';
import { computeSubterraneanSkyVeil, MAX_CAVE_POINT_LIGHTS, MAX_CAVE_SHAFTS } from './types.ts';

export const SOA_UNIFORM_FLOATS = 37 * 4;
export const SOA_UNIFORM_BYTES = SOA_UNIFORM_FLOATS * Float32Array.BYTES_PER_ELEMENT;
export const SOA_VEIL_OFFSET = 144;

const SHAFT_ORIGIN_OFFSET = 12;
const SHAFT_META_OFFSET = 44;
const POINT_POS_OFFSET = 76;
const POINT_COLOR_OFFSET = 92;
const SOA_PT_X_OFFSET = 8;
const SOA_PT_Y_OFFSET = 12;
const SOA_PT_Z_OFFSET = 16;
const SOA_PT_INV_R2_OFFSET = 20;
const SOA_PT_R_OFFSET = 24;
const SOA_PT_G_OFFSET = 28;
const SOA_PT_B_OFFSET = 32;
const SOA_PT_MINDIST_OFFSET = 36;
const SOA_BATCH0_OFFSET = 40;
const SOA_BATCH_STRIDE = 48;
const SOA_LAMP_FWD_OFFSET = 136;
const SOA_PT_FOCUS_OFFSET = 140;
const LOG2_E = Math.LOG2E;
const TWO_PI = Math.PI * 2;
const MAX_CAVE_LIGHT_DIST_M = 360;

function clampF16Max(v: number, maxVal: number): number {
  return Number.isFinite(v) && v > 0 ? Math.min(v, maxVal) : 0;
}

export interface CaveGpuUniformPrepScratch {
  readonly pointScratch: Float32Array;
  readonly pointDist: Float32Array;
  readonly shaftScratch: Float32Array;
  readonly shaftDist: Float32Array;
  readonly orderScratch: Uint8Array;
  readonly prepResult: { activeShafts: number; activePoints: number; activeStarwells: number };
}

export function createCaveGpuUniformPrepScratch(): CaveGpuUniformPrepScratch {
  return {
    pointScratch: new Float32Array(MAX_CAVE_POINT_LIGHTS * 9),
    pointDist: new Float32Array(MAX_CAVE_POINT_LIGHTS),
    shaftScratch: new Float32Array(MAX_CAVE_SHAFTS * 12),
    shaftDist: new Float32Array(MAX_CAVE_SHAFTS),
    orderScratch: new Uint8Array(Math.max(MAX_CAVE_SHAFTS, MAX_CAVE_POINT_LIGHTS)),
    prepResult: { activeShafts: 0, activePoints: 0, activeStarwells: 0 },
  };
}

/**
 * Bakes torch pulse weights, culls frustum-invisible spheres/cylinders conservatively,
 * sorts surviving point lights and shafts closest-first, and clamps f16 inputs cleanly.
 */
export function prepareCaveGpuUniforms(
  src: Float32Array,
  dst: Float32Array,
  scratch: CaveGpuUniformPrepScratch,
  ctx: FrameContext,
  rawShaftCount: number,
  rawPointCount: number,
  reducedMotion: boolean,
  headlampEnabled: boolean,
  fx: number,
  fy: number,
  fz: number,
  rx: number,
  ry: number,
  ux: number,
  uy: number,
  uz: number,
): { activeShafts: number; activePoints: number; activeStarwells: number } {
  dst.fill(0);

  const rawFov = ctx.view.fovRad;
  const frustumEnabled =
    ctx.width >= 1 &&
    ctx.height >= 1 &&
    Number.isFinite(ctx.width) &&
    Number.isFinite(ctx.height) &&
    Number.isFinite(rawFov) &&
    rawFov > 0 &&
    rawFov < Math.PI;
  let tanHx = 0;
  let tanHy = 0;
  let invNormX = 0;
  let invNormY = 0;
  if (frustumEnabled) {
    const safeFov = Math.min(Math.PI - 0.01, Math.max(0.01, rawFov));
    tanHy = Math.tan(safeFov * 0.5);
    tanHx = tanHy * (ctx.width / ctx.height);
    invNormX = 1 / Math.hypot(1, tanHx);
    invNormY = 1 / Math.hypot(1, tanHy);
  }

  const timeS = reducedMotion ? 0 : (src[3] ?? 0);
  const pulseHz = src[7] ?? 0;
  const pulsePhase = timeS * pulseHz * TWO_PI;
  const headlampFocus = src[6] ?? 0;
  const { pointScratch, pointDist, shaftScratch, shaftDist, orderScratch, prepResult } = scratch;

  let keptPoints = 0;
  for (let i = 0; i < rawPointCount; i++) {
    const pBase = POINT_POS_OFFSET + i * 4;
    const cBase = POINT_COLOR_OFFSET + i * 4;
    const px = src[pBase] ?? 0;
    const py = src[pBase + 1] ?? 0;
    const pz = src[pBase + 2] ?? 0;
    const invR2 = src[pBase + 3] ?? 0;
    const radiusM = invR2 > 1e-12 ? 1 / Math.sqrt(invR2) : 0;
    if (frustumEnabled) {
      const padR = radiusM + 0.5;
      const vz = px * fx + py * fy + pz * fz;
      if (vz + padR < 0 || vz - padR > MAX_CAVE_LIGHT_DIST_M) continue;
      const vx = px * rx + py * ry;
      if (Math.abs(vx) * invNormX - vz * (tanHx * invNormX) > padR) continue;
      const vy = px * ux + py * uy + pz * uz;
      if (Math.abs(vy) * invNormY - vz * (tanHy * invNormY) > padR) continue;
    }
    const phase = src[cBase + 3] ?? 0;
    const isHeadlamp = phase <= 0.001;
    const pulse = !isHeadlamp && !reducedMotion ? 0.88 + 0.12 * Math.sin(pulsePhase + phase) : 1;
    const minDist = Math.max(0, Math.hypot(px, py, pz) - radiusM);

    const sBase = keptPoints * 9;
    pointScratch[sBase] = px;
    pointScratch[sBase + 1] = py;
    pointScratch[sBase + 2] = pz;
    pointScratch[sBase + 3] = invR2;
    pointScratch[sBase + 4] = clampF16Max((src[cBase] ?? 0) * pulse, 1024);
    pointScratch[sBase + 5] = clampF16Max((src[cBase + 1] ?? 0) * pulse, 1024);
    pointScratch[sBase + 6] = clampF16Max((src[cBase + 2] ?? 0) * pulse, 1024);
    pointScratch[sBase + 7] = minDist;
    pointScratch[sBase + 8] = clampF16Max(isHeadlamp ? headlampFocus : 0, 1);
    pointDist[keptPoints] = minDist;
    orderScratch[keptPoints] = keptPoints;
    keptPoints++;
  }

  for (let i = 1; i < keptPoints; i++) {
    const idx = orderScratch[i] ?? i;
    const key = pointDist[idx] ?? 0;
    let j = i - 1;
    while (j >= 0 && (pointDist[orderScratch[j] ?? 0] ?? 0) > key) {
      orderScratch[j + 1] = orderScratch[j] ?? 0;
      j--;
    }
    orderScratch[j + 1] = idx;
  }

  for (let k = 0; k < MAX_CAVE_POINT_LIGHTS; k++) {
    if (k < keptPoints) {
      const idx = (orderScratch[k] ?? k) * 9;
      dst[SOA_PT_X_OFFSET + k] = pointScratch[idx] ?? 0;
      dst[SOA_PT_Y_OFFSET + k] = pointScratch[idx + 1] ?? 0;
      dst[SOA_PT_Z_OFFSET + k] = pointScratch[idx + 2] ?? 0;
      dst[SOA_PT_INV_R2_OFFSET + k] = pointScratch[idx + 3] ?? 0;
      dst[SOA_PT_R_OFFSET + k] = pointScratch[idx + 4] ?? 0;
      dst[SOA_PT_G_OFFSET + k] = pointScratch[idx + 5] ?? 0;
      dst[SOA_PT_B_OFFSET + k] = pointScratch[idx + 6] ?? 0;
      dst[SOA_PT_MINDIST_OFFSET + k] = pointScratch[idx + 7] ?? 0;
      dst[SOA_PT_FOCUS_OFFSET + k] = pointScratch[idx + 8] ?? 0;
    } else {
      dst[SOA_PT_X_OFFSET + k] = 1e6;
      dst[SOA_PT_INV_R2_OFFSET + k] = 1;
      dst[SOA_PT_MINDIST_OFFSET + k] = 1e6;
      dst[SOA_PT_FOCUS_OFFSET + k] = 0;
    }
  }

  let keptShafts = 0;
  let activeStarwells = 0;
  for (let i = 0; i < rawShaftCount; i++) {
    const oBase = SHAFT_ORIGIN_OFFSET + i * 4;
    const mBase = SHAFT_META_OFFSET + i * 4;
    const ds = src[oBase] ?? 0;
    const du = src[oBase + 1] ?? 0;
    const topH = src[oBase + 2] ?? 0;
    const rawR = src[oBase + 3] ?? 0;
    const gain = src[mBase + 3] ?? 0;
    if (rawR <= 1e-4 || !(gain > 0)) continue;
    const bottomH = src[mBase] ?? 0;
    const decayM = Math.max(src[mBase + 1] ?? 0, 1e-3);
    const radiusM = Math.max(rawR, 1e-3);
    const maxBeamR = radiusM * 1.45;
    const maxSpotR = radiusM * 1.35 * 1.8;

    if (frustumEnabled) {
      const midZ = 0.5 * (topH + bottomH);
      const halfH = 0.5 * Math.max(0, topH - bottomH) + 6;
      const sphereR = Math.hypot(maxSpotR, halfH) + 0.5;
      const vz = ds * fx + du * fy + midZ * fz;
      if (vz + sphereR < 0 || vz - sphereR > MAX_CAVE_LIGHT_DIST_M) continue;
      const vx = ds * rx + du * ry;
      if (Math.abs(vx) * invNormX - vz * (tanHx * invNormX) > sphereR) continue;
      const vy = ds * ux + du * uy + midZ * uz;
      if (Math.abs(vy) * invNormY - vz * (tanHy * invNormY) > sphereR) continue;
    }

    const dHoriz = Math.max(0, Math.hypot(ds, du) - maxSpotR);
    const dVert = topH + 6 < 0 ? -(topH + 6) : Math.max(bottomH - 6, 0);
    const minDist = Math.hypot(dHoriz, dVert);
    const sBase = keptShafts * 12;
    shaftScratch[sBase] = ds;
    shaftScratch[sBase + 1] = du;
    shaftScratch[sBase + 2] = topH;
    shaftScratch[sBase + 3] = bottomH;
    shaftScratch[sBase + 4] = radiusM;
    shaftScratch[sBase + 5] = 1 / decayM;
    shaftScratch[sBase + 6] = -LOG2_E / decayM;
    shaftScratch[sBase + 7] = clampF16Max(gain, 1024);
    const isStarwell = (src[mBase + 2] ?? 0) > 0.5 ? 1 : 0;
    activeStarwells += isStarwell;
    shaftScratch[sBase + 8] = isStarwell;
    shaftScratch[sBase + 9] = minDist;
    shaftScratch[sBase + 10] = maxSpotR * maxSpotR;
    shaftScratch[sBase + 11] = maxBeamR * maxBeamR;
    shaftDist[keptShafts] = minDist;
    orderScratch[keptShafts] = keptShafts;
    keptShafts++;
  }

  for (let i = 1; i < keptShafts; i++) {
    const idx = orderScratch[i] ?? i;
    const key = shaftDist[idx] ?? 0;
    let j = i - 1;
    while (j >= 0 && (shaftDist[orderScratch[j] ?? 0] ?? 0) > key) {
      orderScratch[j + 1] = orderScratch[j] ?? 0;
      j--;
    }
    orderScratch[j + 1] = idx;
  }

  for (let s = 0; s < MAX_CAVE_SHAFTS; s++) {
    const batch = s >> 2;
    const lane = s & 3;
    const bOff = SOA_BATCH0_OFFSET + batch * SOA_BATCH_STRIDE;
    if (s < keptShafts) {
      const idx = (orderScratch[s] ?? s) * 12;
      dst[bOff + lane] = shaftScratch[idx] ?? 0;
      dst[bOff + 4 + lane] = shaftScratch[idx + 1] ?? 0;
      dst[bOff + 8 + lane] = shaftScratch[idx + 2] ?? 0;
      dst[bOff + 12 + lane] = shaftScratch[idx + 3] ?? 0;
      dst[bOff + 16 + lane] = shaftScratch[idx + 4] ?? 1;
      dst[bOff + 20 + lane] = shaftScratch[idx + 5] ?? 1;
      dst[bOff + 24 + lane] = shaftScratch[idx + 6] ?? 0;
      dst[bOff + 28 + lane] = shaftScratch[idx + 7] ?? 0;
      dst[bOff + 32 + lane] = shaftScratch[idx + 8] ?? 0;
      dst[bOff + 36 + lane] = shaftScratch[idx + 9] ?? 0;
      dst[bOff + 40 + lane] = shaftScratch[idx + 10] ?? 0;
      dst[bOff + 44 + lane] = shaftScratch[idx + 11] ?? 0;
    } else {
      dst[bOff + 16 + lane] = 1;
      dst[bOff + 20 + lane] = 1;
      dst[bOff + 36 + lane] = 1e6;
    }
  }

  dst[0] = keptShafts;
  dst[1] = keptPoints;
  dst[2] = src[5] ?? 0;
  dst[3] = timeS;
  dst[4] = src[8] ?? 0;
  dst[5] = src[9] ?? 0;
  dst[6] = src[10] ?? 0;
  dst[7] = src[11] ?? 0;
  dst[SOA_LAMP_FWD_OFFSET] = fx;
  dst[SOA_LAMP_FWD_OFFSET + 1] = fy;
  dst[SOA_LAMP_FWD_OFFSET + 2] = fz;
  dst[SOA_LAMP_FWD_OFFSET + 3] = headlampEnabled ? 1 : 0;
  const enclosure = src[2] ?? 0;
  const depthBelowM = src[11] ?? 0;
  dst[SOA_VEIL_OFFSET] = enclosure;
  dst[SOA_VEIL_OFFSET + 1] = computeSubterraneanSkyVeil(enclosure, depthBelowM);
  dst[SOA_VEIL_OFFSET + 2] = depthBelowM;
  dst[SOA_VEIL_OFFSET + 3] = 1;

  prepResult.activeShafts = keptShafts;
  prepResult.activePoints = keptPoints;
  prepResult.activeStarwells = activeStarwells;
  return prepResult;
}
