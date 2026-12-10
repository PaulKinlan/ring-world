// Deterministic surface anchor sampler for world markings (docs/tasks/world-markings.md):
// casts a short-range ray via `digRaycastView`, computes a deterministic outward unit surface
// normal via central differences on the active volume/heightfield, builds an orthonormal tangent
// rotated by optional `rollRad`, and detects sheltered cave/overhang ceilings within 24 m overhead.
import type { RingPos } from '@arcward/core';
import {
  baseDensityAt,
  type RingContext,
  sampleVolumeInto,
  type VolumeSample,
  type VolumeStore,
} from '@arcward/worldgen';
import type { View } from '../core/types.ts';
import { digRaycastView } from '../digging/raycast.ts';
import { viewDirection } from '../survey/arch.ts';
import { isMarkingPosOnOptionBWindow, normaliseMarkingPosSafe } from './option-b.ts';
import { MAX_MARKING_REACH_M, type MarkingSurfaceSample, type Vec3 } from './types.ts';

const MAX_SAFE_RING_COORD = 1e15;
const GRAD_EPS_M = 0.15;
const SHELTER_PROBES_M = [2, 4, 8, 12, 18, 24] as const;
const sampleScratch: VolumeSample = { densityM: 0, material: 0 };

function evalDensity(
  ctx: RingContext,
  store: VolumeStore | null,
  pos: RingPos,
  ds: number,
  du: number,
  dh: number,
): number {
  const s = pos.s + ds;
  const u = pos.u + du;
  const h = pos.h + dh;
  if (store && store.editedChunkCount > 0) {
    return sampleVolumeInto(ctx, store, pos.ts0, s, u, h, sampleScratch).densityM;
  }
  return baseDensityAt(ctx, pos.ts0, s, u, h);
}

function normalizeVec3(x: number, y: number, z: number, fallback: Vec3): Vec3 {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  const maxAbs = Math.max(ax, ay, az);
  if (!Number.isFinite(maxAbs) || maxAbs <= 1e-12) return fallback;
  const nx = x / maxAbs;
  const ny = y / maxAbs;
  const nz = z / maxAbs;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (!Number.isFinite(len) || len <= 1e-12) return fallback;
  return [nx / len, ny / len, nz / len];
}

function buildOrthonormalTangent(normal: Vec3, yaw: number, rollRad: number): Vec3 {
  // Reference right vector aligned with player yaw (left-handed local frame: right = (-sin yaw, cos yaw, 0)).
  const refX = -Math.sin(yaw);
  const refY = Math.cos(yaw);
  const refZ = 0;

  // Project reference vector onto the tangent plane orthogonal to `normal`.
  const dot = refX * normal[0] + refY * normal[1] + refZ * normal[2];
  let tx = refX - dot * normal[0];
  let ty = refY - dot * normal[1];
  let tz = refZ - dot * normal[2];

  // Fallback if player right vector is nearly collinear with the surface normal.
  const tLenSq = tx * tx + ty * ty + tz * tz;
  if (tLenSq <= 1e-8) {
    // Pick world +s (1, 0, 0) unless normal is nearly parallel to +s, in which case +u (0, 1, 0).
    const fx = Math.abs(normal[0]) < 0.9 ? 1 : 0;
    const fy = Math.abs(normal[0]) < 0.9 ? 0 : 1;
    const fDot = fx * normal[0] + fy * normal[1];
    tx = fx - fDot * normal[0];
    ty = fy - fDot * normal[1];
    tz = -fDot * normal[2];
  }
  const baseT = normalizeVec3(tx, ty, tz, [1, 0, 0]);
  const safeRoll = Number.isFinite(rollRad) ? rollRad : 0;
  if (Math.abs(safeRoll) <= 1e-9) return baseT;

  // Rotate `baseT` around `normal` via Rodrigues formula: t' = t*cos(r) + (n x t)*sin(r).
  const bx = normal[1] * baseT[2] - normal[2] * baseT[1];
  const by = normal[2] * baseT[0] - normal[0] * baseT[2];
  const bz = normal[0] * baseT[1] - normal[1] * baseT[0];
  const c = Math.cos(safeRoll);
  const s = Math.sin(safeRoll);
  return normalizeVec3(baseT[0] * c + bx * s, baseT[1] * c + by * s, baseT[2] * c + bz * s, baseT);
}

function detectSheltered(
  ctx: RingContext,
  store: VolumeStore | null,
  pos: RingPos,
  normal: Vec3,
): boolean {
  // Cave ceilings and steep overhang undersides are sheltered directly.
  if (normal[2] < -0.35) return true;
  // Probe upward along +h for solid rock overhead within 24 m (caves, arches, undercrofts).
  const probeS = pos.s + normal[0] * 0.25;
  const probeU = pos.u + normal[1] * 0.25;
  const probeH = pos.h + normal[2] * 0.25;
  const probeBase: RingPos = { ts0: pos.ts0, s: probeS, u: probeU, h: probeH };
  for (let i = 0; i < SHELTER_PROBES_M.length; i++) {
    const dh = SHELTER_PROBES_M[i] as number;
    if (evalDensity(ctx, store, probeBase, 0, 0, dh) >= 0) {
      return true;
    }
  }
  return false;
}

/**
 * Samples a stampable solid surface along `view` within `min(maxReachM, MAX_MARKING_REACH_M)`.
 * Rejects air misses, water surfaces, and non-finite camera poses cleanly.
 */
export function sampleMarkingSurface(
  ctx: RingContext,
  store: VolumeStore | null,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
  maxReachM = MAX_MARKING_REACH_M,
  rollRad = 0,
): MarkingSurfaceSample {
  const miss = (rejectedWater = false): MarkingSurfaceSample => ({
    hit: false,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    normal: [0, 0, 1],
    tangent: [1, 0, 0],
    distM: 0,
    material: 0,
    sheltered: false,
    rejectedWater,
  });

  if (
    !ctx?.spec ||
    !view?.pos ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.spec.widthM) ||
    ctx.spec.widthM <= 0 ||
    !Number.isFinite(ctx.spec.radiusM) ||
    ctx.spec.radiusM <= 0 ||
    !Number.isFinite(view.pos.ts0) ||
    Math.abs(view.pos.ts0) > MAX_SAFE_RING_COORD ||
    !Number.isFinite(view.pos.s) ||
    Math.abs(view.pos.s) > MAX_SAFE_RING_COORD ||
    !Number.isFinite(view.pos.u) ||
    Math.abs(view.pos.u) > MAX_SAFE_RING_COORD ||
    !Number.isFinite(view.pos.h) ||
    Math.abs(view.pos.h) > MAX_SAFE_RING_COORD ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(maxReachM) ||
    maxReachM <= 0
  ) {
    return miss(false);
  }

  const reachM = Math.min(maxReachM, MAX_MARKING_REACH_M);
  let rayHit: ReturnType<typeof digRaycastView>;
  try {
    rayHit = digRaycastView(ctx, store, view, reachM);
  } catch {
    return miss(false);
  }
  if (!rayHit.hit) return miss(false);
  if (rayHit.material === ctx.materialIds.water) return miss(true);
  if (
    !Number.isFinite(rayHit.distM) ||
    rayHit.distM < 0 ||
    !Number.isFinite(rayHit.pos.ts0) ||
    !Number.isFinite(rayHit.pos.s) ||
    !Number.isFinite(rayHit.pos.u) ||
    !Number.isFinite(rayHit.pos.h)
  ) {
    return miss(false);
  }

  const hitPos = normaliseMarkingPosSafe(rayHit.pos, ctx.spec.circumferenceM);
  if (
    !Number.isFinite(hitPos.ts0) ||
    !Number.isFinite(hitPos.s) ||
    !Number.isFinite(hitPos.u) ||
    !Number.isFinite(hitPos.h)
  ) {
    return miss(false);
  }
  if (isMarkingPosOnOptionBWindow(ctx.spec, hitPos)) {
    return miss(false);
  }
  const rayDir = viewDirection(view.yaw, view.pitch);
  const backFallback = normalizeVec3(-rayDir[0], -rayDir[1], -rayDir[2], [0, 0, 1]);

  // Outward normal points along `-grad(densityM)` (densityM > 0 solid, < 0 open air).
  let gx = 0;
  let gy = 0;
  let gz = 0;
  let sheltered = false;
  try {
    gx =
      evalDensity(ctx, store, hitPos, GRAD_EPS_M, 0, 0) -
      evalDensity(ctx, store, hitPos, -GRAD_EPS_M, 0, 0);
    gy =
      evalDensity(ctx, store, hitPos, 0, GRAD_EPS_M, 0) -
      evalDensity(ctx, store, hitPos, 0, -GRAD_EPS_M, 0);
    gz =
      evalDensity(ctx, store, hitPos, 0, 0, GRAD_EPS_M) -
      evalDensity(ctx, store, hitPos, 0, 0, -GRAD_EPS_M);
  } catch {
    return miss(false);
  }
  let normal = normalizeVec3(-gx, -gy, -gz, backFallback);

  // Ensure the decal normal faces the approaching viewer on thin/double-sided walls.
  const facing = normal[0] * rayDir[0] + normal[1] * rayDir[1] + normal[2] * rayDir[2];
  if (facing > 0) {
    normal = [-normal[0], -normal[1], -normal[2]];
  }

  const tangent = buildOrthonormalTangent(normal, view.yaw, rollRad);
  try {
    sheltered = detectSheltered(ctx, store, hitPos, normal);
  } catch {
    sheltered = false;
  }

  return {
    hit: true,
    pos: hitPos,
    normal,
    tangent,
    distM: rayHit.distM,
    material: rayHit.material,
    sheltered,
    rejectedWater: false,
  };
}
