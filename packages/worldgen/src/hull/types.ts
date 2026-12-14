// Core types, deterministic hull constants, material catalog, and RingContext cache for
// G10 The hull walk (docs/tasks/worldgen-hull.md, docs/design/60-the-hull-walk.md, #4951).
// Pure exact arithmetic + @arcward/rng only (zero banned Math.* or wall-clock calls).
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, seed32 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { worldgenRootSeed } from '../context/seed-lineage.ts';

/** Feature flag token gating G10 The hull walk (`?flags=hull-walk`). */
export const HULL_WALK_FLAG = 'hull-walk';

/** Closed catalog of underside hull materials (stable indices 0..8 for GPU packing). */
export const HULL_MATERIALS = [
  'plate',
  'rib',
  'patch',
  'scar',
  'radiator',
  'rim-root',
  'spill-pipe',
  'hatch',
  'window-frame',
] as const;

export type HullMaterial = (typeof HULL_MATERIALS)[number];

export const HULL_MATERIAL_IDS: Readonly<Record<HullMaterial, number>> = Object.freeze({
  plate: 0,
  rib: 1,
  patch: 2,
  scar: 3,
  radiator: 4,
  'rim-root': 5,
  'spill-pipe': 6,
  hatch: 7,
  'window-frame': 8,
});

/** Notable surveyable hull underside feature classes (Design 60 HU2). */
export const HULL_FEATURE_KINDS = [
  'hatch',
  'impact-scar',
  'radiator-field',
  'rim-root',
  'spill-pipe',
  'patch-bay',
  'rib-node',
] as const;

export type HullFeatureKind = (typeof HULL_FEATURE_KINDS)[number];

/** Surface LOD level accepted by `hullSurface` / `hullSurfaceInto`. */
export type HullDetail = 'coarse' | 'medium' | 'fine' | number;

/** Sector address accepted by `hullHatches` and `hullFeaturesInSector`. */
export type HullSector = number | { readonly i: number; readonly j: number };

/** Deterministic airlock hatch linking an undercroft junction hall to the ring's outer hull. */
export interface HullHatch {
  readonly id: string;
  readonly seed: number;
  /** Threshold position on the outer underside of the hull (`h` is outer hull elevation). */
  readonly pos: RingPos;
  /** Connected standing position inside the Builders' undercroft junction hall above. */
  readonly undercroftPos: RingPos;
  /** Unbreakable ring foundation elevation at this column, metres. */
  readonly foundationH: number;
  /** Interior terrain surface elevation above this column, metres. */
  readonly surfaceH: number;
  /** Vertical airlock shaft length `undercroftPos.h - pos.h` in metres (`> 0`). */
  readonly shaftLengthM: number;
  /** Exterior hatch collar radius in metres. */
  readonly radiusM: number;
  /** Orientation angle in radians aligned to the ring structural rib grid. */
  readonly orientationRad: number;
  /** True when the interior undercroft junction sits below the ring's water level. */
  readonly undercroftFlooded: boolean;
  /** Sector grid coordinates `(i, j)` containing this hatch. */
  readonly sectorI: number;
  readonly sectorJ: number;
}

/** Mutable scratch sample populated by `hullSurfaceInto` (zero heap allocations per query). */
export interface HullSurfaceSample {
  /** Smooth structural outer-hull deck baseline in ring `h` coordinates (metres, `< foundationH`). */
  datumM: number;
  /**
   * Signed outward structural relief in metres relative to `datumM`:
   * positive protrudes outward into space (ribs, patch plates, radiator fins, rim roots, spill pipes);
   * negative recesses inward toward the ring (impact scars, panel seams, hatch wells).
   */
  reliefM: number;
  /** Exact ring-coordinate `h` of the outer hull surface (`datumM - reliefM`). */
  heightM: number;
  /** Outward-pointing unit normal components in `(s, u, h)` (`[0, 0, -1]` on flat deck). */
  normalS: number;
  normalU: number;
  normalH: number;
  /** Dominant surface material classification. */
  material: HullMaterial;
  /** Dense `0..8` material enum index matching `HULL_MATERIAL_IDS[material]`. */
  materialId: number;
  /** PBR surface roughness in `[0, 1]` for hard airless exterior shading. */
  roughness: number;
  /** Boot/magnetic grip factor in `[0, 1]` for `sim-hull-walk` hold limits. */
  grip: number;
  /** Self-luminous thermal/beacon intensity in `[0, 1]` (radiator louvers & hatch rings). */
  emissive: number;
  /** Dominant notable hull feature class at this point, or `null` on plain deck/ribs. */
  featureKind: HullFeatureKind | null;
}

/** Notable underside landmark returned for the survey & field guide (Design 60). */
export interface HullFeature {
  readonly id: string;
  readonly kind: HullFeatureKind;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly reliefM: number;
  readonly salience: number;
  readonly nameSeed: number;
  readonly sectorI: number;
  readonly sectorJ: number;
}

/** Allocates a reusable `HullSurfaceSample` scratch record. */
export function createHullSurfaceSample(): HullSurfaceSample {
  return {
    datumM: 0,
    reliefM: 0,
    heightM: 0,
    normalS: 0,
    normalU: 0,
    normalH: -1,
    material: 'plate',
    materialId: HULL_MATERIAL_IDS.plate,
    roughness: 0.62,
    grip: 1,
    emissive: 0,
    featureKind: null,
  };
}

/** Normalizes a `HullDetail` level into `0` (coarse), `1` (medium), or `2` (fine). */
export function normalizeHullDetail(detail: HullDetail | undefined): 0 | 1 | 2 {
  if (detail === undefined || detail === 'fine') return 2;
  if (detail === 'coarse') return 0;
  if (detail === 'medium') return 1;
  if (typeof detail === 'number' && Number.isFinite(detail)) {
    if (detail <= 0) return 0;
    if (detail < 2) return 1;
    return 2;
  }
  return 2;
}

/** Primary rib spacing along `u` and nominal spacing along `s`, metres (matches 512 m undercroft). */
export const HULL_PRIMARY_RIB_SPACING_M = 512;
/** Secondary cross-rib spacing, metres (1 L0 tile). */
export const HULL_SECONDARY_RIB_SPACING_M = 64;
/** Modular hull armor plate tile pitch, metres (divides 64 m tile evenly). */
export const HULL_PLATE_PITCH_M = 32;
/** Nominal impact-scar lattice cell size, metres (`32` L0 tiles). */
export const HULL_SCAR_CELL_M = 2_048;
/** Nominal radiator-field lattice cell size, metres (`16` L0 tiles). */
export const HULL_RADIATOR_CELL_M = 1_024;
/** Nominal spill-pipe manifold lattice cell size, metres (`16` L0 tiles). */
export const HULL_SPILL_CELL_M = 1_024;
/** Nominal patch-bay lattice cell size, metres (`8` L0 tiles). */
export const HULL_PATCH_CELL_M = 512;
/** Hatch candidate super-cell spacing along `u` and nominal along `s`, metres (`64` L0 tiles = 8 undercroft junctions). */
export const HULL_HATCH_CELL_M = 4_096;
/** Undercroft junction grid spacing, metres (mirrors `caves/types.ts` `UNDERCROFT_GRID_M`). */
export const HULL_UNDERCROFT_GRID_M = 512;
/** Undercroft tiles per junction (`512 / 64 = 8`). */
export const HULL_UNDERCROFT_TILES_PER_CELL = HULL_UNDERCROFT_GRID_M / TILE_BASE_M;
/** Exterior airlock hatch collar radius, metres. */
export const HULL_HATCH_RADIUS_M = 3.5;
/** Rim-wall root band starts at this fraction of `ctx.halfWidthM`. */
export const HULL_RIM_ROOT_START_FRAC = 0.86;
/** Maximum notable hull features returned per sector. */
export const HULL_MAX_SECTOR_FEATURES = 24;

export interface HullContext {
  readonly baseSeed32: number;
  readonly ribSeed: number;
  readonly plateSeed: number;
  readonly patchSeed: number;
  readonly scarSeed: number;
  readonly radiatorSeed: number;
  readonly spillSeed: number;
  readonly hatchSeed: number;
  readonly noiseSeed: number;
  /** Smooth structural outer-hull deck baseline in ring `h` coordinates (strictly `< foundationH`). */
  readonly datumM: number;
  /** Exact integer wrap periods around `ctx.spec.circumferenceM` guaranteeing zero seam at `s = 0`. */
  readonly primaryRibPeriodS: number;
  readonly secondaryRibPeriodS: number;
  readonly platePeriodS: number;
  readonly patchPeriodS: number;
  readonly scarPeriodS: number;
  readonly radiatorPeriodS: number;
  readonly spillPeriodS: number;
  readonly hatchPeriodS: number;
  /** Number of 512 m undercroft junctions per hatch super-cell along `s` (`>= 8`). */
  readonly hatchJunctionsS: number;
  /** Number of 512 m undercroft junctions per hatch super-cell along `u` (`>= 8`). */
  readonly hatchJunctionsU: number;
  /** Hatch super-cell edge length along `s` in metres (`hatchJunctionsS * 512`). */
  readonly hatchCellSM: number;
  /** Hatch super-cell edge length along `u` in metres (`hatchJunctionsU * 512`). */
  readonly hatchCellUM: number;
  readonly hatchCellCache: Map<string, HullHatch | null>;
  readonly spillSeaCache: Map<string, boolean>;
}

const hullContextCache = new WeakMap<RingContext, HullContext>();

/** Computes an exact positive integer wrap period along `circumferenceM` for nominal cell spacing `spacingM`. */
function periodicCellCount(circumferenceM: number, spacingM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 1;
  return Math.max(1, Math.round(circumferenceM / spacingM));
}

/**
 * Computes the smooth cylindrical outer-hull deck elevation `datumM` (metres in ring `h`
 * coordinates, strictly below the sculpted foundation across every ring class & terrain generator).
 */
export function computeHullDatumM(ctx: RingContext): number {
  const minGround = Number.isFinite(ctx.minPossibleHeightM) ? ctx.minPossibleHeightM : -400;
  return Math.min(-520, Math.floor(minGround - 360));
}

/** Returns the cached deterministic `HullContext` for `ctx`. */
export function getHullContext(ctx: RingContext): HullContext {
  const existing = hullContextCache.get(ctx);
  if (existing) return existing;

  const base64 = deriveSeed(worldgenRootSeed(ctx.spec), 'hull');
  const C = ctx.spec.circumferenceM;

  // Hatch super-cells scale cleanly to <= 4 sub-cells per sector along both `s` and `u`
  // (snapped to 512 m undercroft junctions, minimum 4,096 m = 8 junctions) so every ring class
  // from small to great evaluates a sector in O(1) with a genuinely sparse set of hatches.
  const S = sectorSizeM(ctx.spec);
  const undercroftCountS = Math.max(
    1,
    Math.floor(ctx.tilesAround0 / HULL_UNDERCROFT_TILES_PER_CELL),
  );
  const rawJuncS = Math.max(
    8,
    Math.floor(Math.max(HULL_HATCH_CELL_M, S / 4) / HULL_UNDERCROFT_GRID_M),
  );
  const hatchJunctionsS = Math.min(undercroftCountS, rawJuncS);
  const hatchCellSM = hatchJunctionsS * HULL_UNDERCROFT_GRID_M;
  const hatchCellsS = Math.max(1, Math.floor(undercroftCountS / hatchJunctionsS));

  const targetCellUM = Math.max(HULL_HATCH_CELL_M, Math.min(S / 4, ctx.spec.widthM * 0.25));
  const hatchJunctionsU = Math.max(8, Math.floor(targetCellUM / HULL_UNDERCROFT_GRID_M));
  const hatchCellUM = hatchJunctionsU * HULL_UNDERCROFT_GRID_M;

  const built: HullContext = {
    baseSeed32: seed32(base64),
    ribSeed: seed32(deriveSeed(base64, 'rib')),
    plateSeed: seed32(deriveSeed(base64, 'plate')),
    patchSeed: seed32(deriveSeed(base64, 'patch')),
    scarSeed: seed32(deriveSeed(base64, 'scar')),
    radiatorSeed: seed32(deriveSeed(base64, 'radiator')),
    spillSeed: seed32(deriveSeed(base64, 'spill')),
    hatchSeed: seed32(deriveSeed(base64, 'hatch')),
    noiseSeed: seed32(deriveSeed(base64, 'noise')),
    datumM: computeHullDatumM(ctx),
    primaryRibPeriodS: periodicCellCount(C, HULL_PRIMARY_RIB_SPACING_M),
    secondaryRibPeriodS: periodicCellCount(C, HULL_SECONDARY_RIB_SPACING_M),
    platePeriodS: periodicCellCount(C, HULL_PLATE_PITCH_M),
    patchPeriodS: periodicCellCount(C, HULL_PATCH_CELL_M),
    scarPeriodS: periodicCellCount(C, HULL_SCAR_CELL_M),
    radiatorPeriodS: periodicCellCount(C, HULL_RADIATOR_CELL_M),
    spillPeriodS: periodicCellCount(C, HULL_SPILL_CELL_M),
    hatchPeriodS: hatchCellsS,
    hatchJunctionsS,
    hatchJunctionsU,
    hatchCellSM,
    hatchCellUM,
    hatchCellCache: new Map(),
    spillSeaCache: new Map(),
  };
  hullContextCache.set(ctx, built);
  return built;
}

/** Validates a `RingContext` before evaluating hull queries. */
export function isValidHullContext(ctx: RingContext | null | undefined): ctx is RingContext {
  return (
    !!ctx &&
    typeof ctx === 'object' &&
    !Array.isArray(ctx) &&
    !!ctx.spec &&
    typeof ctx.spec === 'object' &&
    !Array.isArray(ctx.spec) &&
    Number.isFinite(ctx.tilesAround0) &&
    ctx.tilesAround0 > 0 &&
    Number.isFinite(ctx.halfWidthM) &&
    ctx.halfWidthM > 0 &&
    Number.isFinite(ctx.spec.circumferenceM) &&
    ctx.spec.circumferenceM > 0
  );
}

/**
 * Normalizes `(ts0, s)` into canonical wrapped `[0, tilesAround0) x [0, TILE_BASE_M)` without
 * float64 precision loss on great rings, and writes `[nTs0, nS, sNorm]` into `out`.
 */
export function normaliseHullTS(
  tilesAround0: number,
  invTilesAround0: number,
  ts0: number,
  s: number,
  out: [number, number, number],
): void {
  if (
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s)
  ) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  let nTs0 = ts0;
  let nS = s;
  if (!Number.isInteger(nTs0)) {
    const whole = Math.floor(nTs0);
    const fracS = (nTs0 - whole) * TILE_BASE_M;
    if (Number.isFinite(nS + fracS)) nS += fracS;
    nTs0 = whole;
  }
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (!Number.isFinite(nS) || nS < 0) {
      nS = 0;
    } else if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    }
    const nextTs0 = nTs0 + carry;
    nTs0 = Number.isFinite(nextTs0)
      ? nextTs0
      : floorMod(nTs0, tilesAround0) + floorMod(carry, tilesAround0);
  }
  if (nTs0 < 0 || nTs0 >= tilesAround0) {
    nTs0 = floorMod(nTs0, tilesAround0);
  }
  if (nTs0 === 0) nTs0 = 0;
  if (nS === 0) nS = 0;
  let sNorm = (nTs0 + nS / TILE_BASE_M) * invTilesAround0;
  if (!Number.isFinite(sNorm) || sNorm < 0 || sNorm >= 1) {
    sNorm = floorMod(sNorm, 1);
    if (!Number.isFinite(sNorm) || sNorm >= 1 || sNorm < 0) sNorm = 0;
  }
  out[0] = nTs0;
  out[1] = nS;
  out[2] = sNorm;
}

/** Deterministic uint32 cell hash folding high bits of `ix` for great-ring safety. */
export function hashHullCell2(seed: number, ix: number, iu: number, salt = 0): number {
  const ixLo = ix | 0;
  const ixHi = Math.floor(ix / 0x1_0000_0000) | 0;
  const mixedSeed =
    ixHi === 0 ? (seed ^ salt) | 0 : (seed ^ salt ^ Math.imul(ixHi, 0x9e37_79b1)) | 0;
  // Murmur-style 32-bit avalanche matching `@arcward/rng` determinism without allocations.
  let h = (mixedSeed ^ Math.imul(ixLo, 0x85eb_ca77) ^ Math.imul(iu | 0, 0xc2b2_ae3d)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85eb_ca77);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae3d);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Maps a uint32 hash to a deterministic float in `[0, 1)`. */
export function u32ToUnit(u: number): number {
  return (u >>> 0) / 4_294_967_296;
}
