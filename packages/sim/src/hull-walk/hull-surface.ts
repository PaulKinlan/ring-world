// Hull surface access for the hull walk: the `@arcward/worldgen` underside (task worldgen-hull,
// #4951) behind a small sampler interface, plus a flat stand-in for tests and partial specs.
import type { RingPos, RingSpec } from '@arcward/core';
import {
  createHullSurfaceSample,
  HULL_WALK_FLAG,
  type HullDetail,
  type HullFeatureKind,
  type HullHatch,
  type HullMaterial,
  type HullSurfaceSample,
  hullHatchesNear,
  hullSurfaceInto,
} from '@arcward/worldgen';
import { sharedRingContext } from '../water/state.ts';

export {
  createHullSurfaceSample,
  HULL_WALK_FLAG,
  type HullDetail,
  type HullFeatureKind,
  type HullHatch,
  type HullMaterial,
  type HullSurfaceSample,
};

/** Zero-allocation underside surface sampler (worldgen's `hullSurfaceInto`, or a test fixture). */
export interface HullSurfaceSampler {
  sampleInto(
    pos: Pick<RingPos, 'ts0' | 's' | 'u'> & { readonly h?: number },
    detail: HullDetail | undefined,
    out: HullSurfaceSample,
  ): HullSurfaceSample;
}

/** Deterministic flat-deck sampler for headless tests and partial ring specs. */
export function createFlatHullSampler(datumM = -520, grip = 1): HullSurfaceSampler {
  const safeDatum = Number.isFinite(datumM) ? datumM : -520;
  const safeGrip = Number.isFinite(grip) ? Math.max(0, Math.min(1, grip)) : 1;
  return {
    sampleInto(_pos, _detail, out) {
      out.datumM = safeDatum;
      out.reliefM = 0;
      out.heightM = safeDatum;
      out.normalS = 0;
      out.normalU = 0;
      out.normalH = -1;
      out.material = 'plate';
      out.materialId = 0;
      out.roughness = 0.62;
      out.grip = safeGrip;
      out.emissive = 0;
      out.featureKind = null;
      return out;
    },
  };
}

/** True when `ring` carries everything `@arcward/worldgen` needs to build a `RingContext`. */
function isFullRingSpec(ring: RingSpec | null | undefined): ring is RingSpec {
  return (
    ring != null &&
    typeof ring.seed === 'bigint' &&
    typeof ring.ringClass === 'string' &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0
  );
}

/** The real generated underside of `ring` (worldgen `hullSurfaceInto`), or null for partial specs. */
export function createWorldgenHullSampler(ring: RingSpec): HullSurfaceSampler | null {
  if (!isFullRingSpec(ring)) return null;
  try {
    const ctx = sharedRingContext(ring);
    return {
      sampleInto(pos, detail, out) {
        return hullSurfaceInto(ctx, pos, detail, out);
      },
    };
  } catch {
    return null;
  }
}

/** Nearby generated hatches of `ring` (worldgen `hullHatchesNear`), or null for partial specs. */
export function createWorldgenHatchesProvider(
  ring: RingSpec,
): ((pos: RingPos, radiusM: number) => readonly HullHatch[]) | null {
  if (!isFullRingSpec(ring)) return null;
  try {
    const ctx = sharedRingContext(ring);
    return (pos, radiusM) => hullHatchesNear(ctx, pos, radiusM);
  } catch {
    return null;
  }
}
