// Spatial guards, reach checks, protected-zone rules, and height sampling for `sim-sidekick-terraform` (#4876).
import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import {
  featuresNear,
  heightAt,
  type RingContext,
  sampleVolumeInto,
  VOLUME_BAND_M,
  type VolumeSample,
  type VolumeStore,
} from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import { PROTECTED_ZONE_RADIUS_M } from '../cairns/types.ts';
import { isDigPosOnOptionBWindow, wrapDigDeltaS } from '../digging/excavation.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  SIDEKICK_MAX_STROKE_RADIUS_M,
  SIDEKICK_TERRAFORM_REACH_M,
  type SidekickDronePose,
} from './types.ts';

const sampleScratch: VolumeSample = { densityM: 0, material: 0 };

/** Checks whether all 4 `RingPos` coordinates are finite numbers. */
export function isFiniteRingPos(
  pos: Readonly<RingPos> | null | undefined,
): pos is Readonly<RingPos> {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Computes wrapped 3D ring distance `(ds, du, dh)` between two `RingPos` coordinates. */
export function ringDistanceM(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circumferenceM: number,
): number {
  const ds = wrapDigDeltaS(a, b, circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.hypot(ds, du, dh);
}

/** Verifies the drone is landed and within `SIDEKICK_TERRAFORM_REACH_M` of `targetPos`. */
export function isDroneWithinReach(
  drone: SidekickDronePose,
  targetPos: Readonly<RingPos>,
  spec: RingSpec,
  maxReachM = SIDEKICK_TERRAFORM_REACH_M,
): boolean {
  if (!drone?.grounded || !isFiniteRingPos(drone.pos) || !isFiniteRingPos(targetPos)) {
    return false;
  }
  const dist = ringDistanceM(drone.pos, targetPos, spec.circumferenceM);
  return Number.isFinite(dist) && dist <= maxReachM;
}

/**
 * Checks spawn anchor (`35 m`), notable landmarks (`FeatureSource` / worldgen features within
 * `35 m`), and Option B cylindrical glass window strips around `targetPos` + `areaRadiusM`.
 */
export function isProtectedTerraformArea(
  ctx: RingContext,
  targetPos: Readonly<RingPos>,
  areaRadiusM: number,
  opts?: {
    readonly featureSource?: FeatureSource | null;
    readonly spawnAnchor?: Readonly<RingPos> | null;
  },
): boolean {
  const C = ctx.spec.circumferenceM;
  const normTarget = normalisePos(targetPos, C);
  const safeRadius = Number.isFinite(areaRadiusM) ? Math.max(0, areaRadiusM) : 0;
  const zoneRadius = PROTECTED_ZONE_RADIUS_M + safeRadius;
  const zoneSq = zoneRadius * zoneRadius;

  const anchor = opts?.spawnAnchor;
  if (anchor && isFiniteRingPos(anchor)) {
    const normAnchor = normalisePos(anchor, C);
    const ds = wrapDigDeltaS(normAnchor, normTarget, C);
    const du = normTarget.u - normAnchor.u;
    if (ds * ds + du * du < zoneSq) return true;
  }

  let nearby: ReturnType<FeatureSource['featuresNear']> | null = null;
  if (opts?.featureSource) {
    try {
      nearby = opts.featureSource.featuresNear(ctx.spec, normTarget, zoneRadius);
    } catch {
      nearby = null;
    }
  } else {
    try {
      nearby = featuresNear(ctx, normTarget, zoneRadius);
    } catch {
      nearby = null;
    }
  }
  if (Array.isArray(nearby)) {
    for (let i = 0; i < nearby.length; i++) {
      const f = nearby[i];
      if (!f || !isFiniteRingPos(f.pos)) continue;
      const normFeature = normalisePos(f.pos, C);
      const ds = wrapDigDeltaS(normFeature, normTarget, C);
      const du = normTarget.u - normFeature.u;
      if (ds * ds + du * du < zoneSq) return true;
    }
  }

  if (isDigPosOnOptionBWindow(ctx.spec, normTarget)) return true;
  if (safeRadius > 0) {
    const probes: readonly RingPos[] = [
      normalisePos({ ...normTarget, s: normTarget.s + safeRadius }, C),
      normalisePos({ ...normTarget, s: normTarget.s - safeRadius }, C),
      { ...normTarget, u: normTarget.u + safeRadius },
      { ...normTarget, u: normTarget.u - safeRadius },
    ];
    for (let i = 0; i < probes.length; i++) {
      if (isDigPosOnOptionBWindow(ctx.spec, probes[i] as RingPos)) return true;
    }
  }
  return false;
}

/** Estimates surface `h` at `(ts0, s, u)` accounting for any already-edited volume chunks. */
export function sampleSurfaceHeightM(
  ctx: RingContext,
  store: VolumeStore,
  pos: Readonly<RingPos>,
): number {
  const groundH = heightAt(ctx, pos.ts0, pos.s, pos.u);
  if (store.editedChunkCount === 0) return groundH;
  const topH = groundH + VOLUME_BAND_M;
  const botH = Math.max(0, groundH - VOLUME_BAND_M);
  let prevH = topH;
  sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u, topH, sampleScratch);
  let prevD = sampleScratch.densityM;
  const step = 0.25;
  for (let h = topH - step; h >= botH; h -= step) {
    sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u, h, sampleScratch);
    const d = sampleScratch.densityM;
    if (prevD <= 0 && d > 0) {
      const denom = d - prevD;
      const t = denom > 1e-6 ? -prevD / denom : 0.5;
      return prevH + (h - prevH) * t;
    }
    prevH = h;
    prevD = d;
  }
  return groundH;
}

/** Generates deterministic seam-wrapped brush stroke centres covering `radiusM`. */
export function buildStrokePlan(
  ctx: RingContext,
  centre: RingPos,
  radiusM: number,
): readonly RingPos[] {
  const C = ctx.spec.circumferenceM;
  const normCentre = normalisePos(centre, C);
  if (radiusM <= SIDEKICK_MAX_STROKE_RADIUS_M) {
    return [normCentre];
  }
  const plan: RingPos[] = [normCentre];
  const step = SIDEKICK_MAX_STROKE_RADIUS_M * 1.15;
  const maxRingR = Math.max(0.25, radiusM - SIDEKICK_MAX_STROKE_RADIUS_M * 0.35);
  for (let r = step; r <= maxRingR + 1e-4; r += step) {
    const count = Math.max(4, Math.min(12, Math.round((2 * Math.PI * r) / step)));
    for (let i = 0; i < count; i++) {
      const theta = (i / count) * Math.PI * 2;
      const ds = Math.cos(theta) * r;
      const du = Math.sin(theta) * r;
      plan.push(
        normalisePos(
          { ts0: normCentre.ts0, s: normCentre.s + ds, u: normCentre.u + du, h: normCentre.h },
          C,
        ),
      );
      if (plan.length >= 24) return plan;
    }
  }
  return plan;
}

/** Exposed for shared unit tests / diagnostics using `sharedRingContext`. */
export function ringContextForSpec(spec: RingSpec): RingContext {
  return sharedRingContext(spec);
}
