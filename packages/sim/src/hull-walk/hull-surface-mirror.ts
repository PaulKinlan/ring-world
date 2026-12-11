// Temporary local structural mirror for `@arcward/worldgen` `worldgen-hull` (#4951, PR #5149).
// Matches `packages/worldgen/src/hull/types.ts` 1:1 so `sim-hull-walk` (#4952) can develop and test
// in parallel; swap type re-exports to `@arcward/worldgen` once PR #5149 lands on `main`.
import type { RingPos } from '@arcward/core';

/** Feature flag gating Idea G10 (The hull walk). */
export const HULL_WALK_FLAG = 'hull-walk';

/** Hull surface detail level (`'coarse'`, `'medium'`, or `'fine'`). */
export type HullDetail = 'coarse' | 'medium' | 'fine';

/** Physical underside material classifications matching `worldgen-hull` (#4951). */
export type HullMaterial =
  | 'plate'
  | 'rib'
  | 'patch'
  | 'scar'
  | 'radiator'
  | 'rim-root'
  | 'spill-pipe'
  | 'hatch'
  | 'window-frame';

/** Notable underside hull feature kinds matching `worldgen-hull` (#4951). */
export type HullFeatureKind =
  | 'hatch'
  | 'impact-scar'
  | 'radiator-field'
  | 'rim-root'
  | 'spill-pipe'
  | 'patch-bay'
  | 'rib-node';

/** Sparse exterior airlock hatch anchored to a Builders' undercroft junction (#4951). */
export interface HullHatch {
  readonly id: string;
  readonly seed: number;
  /** Exterior hatch threshold on the underside of the ring (`h < foundationH`). */
  readonly pos: RingPos;
  /** Verified interior Builders' undercroft junction point (`carveM > 0`). */
  readonly undercroftPos: RingPos;
  readonly foundationH: number;
  readonly surfaceH: number;
  readonly shaftLengthM: number;
  readonly radiusM: number;
  readonly orientationRad: number;
  readonly undercroftFlooded: boolean;
  readonly sectorI: number;
  readonly sectorJ: number;
}

/** Mutable sample written by `HullSurfaceSampler.sampleInto` (matches `worldgen-hull` `HullSurfaceSample`). */
export interface HullSurfaceSample {
  datumM: number;
  reliefM: number;
  heightM: number;
  normalS: number;
  normalU: number;
  normalH: number;
  material: HullMaterial;
  materialId: number;
  roughness: number;
  grip: number;
  emissive: number;
  featureKind: HullFeatureKind | null;
}

/** Zero-allocation hull underside surface sampler interface (backed by `hullSurfaceInto` or test fixtures). */
export interface HullSurfaceSampler {
  sampleInto(
    pos: Pick<RingPos, 'ts0' | 's' | 'u'> & { readonly h?: number },
    detail: HullDetail | undefined,
    out: HullSurfaceSample,
  ): HullSurfaceSample;
}

/** Allocates a reusable `HullSurfaceSample` initialized to flat deck defaults. */
export function createHullSurfaceSample(): HullSurfaceSample {
  return {
    datumM: -520,
    reliefM: 0,
    heightM: -520,
    normalS: 0,
    normalU: 0,
    normalH: -1,
    material: 'plate',
    materialId: 0,
    roughness: 0.62,
    grip: 1,
    emissive: 0,
    featureKind: null,
  };
}

/** Creates a deterministic flat-deck `HullSurfaceSampler` for headless tests and fallbacks. */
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
