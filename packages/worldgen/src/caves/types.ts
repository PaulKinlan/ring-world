// Core types, province theme mapping, and RingContext seed cache for deterministic 3D caves
// (docs/tasks/worldgen-caves.md, docs/design/16-caves-and-underground.md).
// Pure exact arithmetic + @arcward/detmath + @arcward/rng only.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { deriveSeed, seed32 } from '@arcward/rng';
import type { ProvinceStyleEntry, RingContext } from '../context/ring-context.ts';

/** URL/query opt-in flag (`?flags=natural-caves`) enabling natural caves inside terrain volumes. */
export const NATURAL_CAVES_FLAG = 'natural-caves';

/** Subterranean void classification reported by `caveSampleInto`. */
export type CaveKind = 'none' | 'tunnel' | 'cavern' | 'sinkhole' | 'undercroft' | 'starwell';

/** Province-derived or architectural subterranean theme. */
export type CaveTheme =
  | 'root-hall'
  | 'ember-tube'
  | 'ice-hollow'
  | 'sea-cave'
  | 'slot-cave'
  | 'undercroft';

/** Surface or foundation entrance descriptor returned by `caveEntrancesNear`. */
export type CaveEntranceKind = 'sinkhole' | 'mouth' | 'starwell';

/** Deterministic parent-owned cave entrance or starwell observation shaft. */
export interface CaveEntrance {
  readonly id: number;
  readonly kind: CaveEntranceKind;
  readonly theme: CaveTheme;
  /** Surface (or shaft collar) ring position (`h` matches local terrain surface). */
  readonly pos: RingPos;
  /** Maximum outer carved cylinder radius in metres (`carveM === 0` strictly beyond this). */
  readonly radiusM: number;
  /** Upper opening elevation in metres (may extend slightly above sloped collar). */
  readonly topHM: number;
  /** Deepest floor elevation of the shaft in metres (`>= foundationH + FOUNDATION_SHELL_MARGIN_M`). */
  readonly bottomHM: number;
  /** Vertical shaft depth `Math.max(0, topHM - bottomHM)` in metres. */
  readonly depthM: number;
}

/** Mutable scratch record filled by `caveSampleInto` (zero heap allocations per sample). */
export interface CaveSample {
  /** Positive distance inside carved cave air in metres, or `0` inside solid rock. */
  carveM: number;
  /** Classification of the dominant cave feature at the queried point. */
  kind: CaveKind;
  /** Subterranean biome / structural theme. */
  theme: CaveTheme;
  /** Normalized `[0, 1]` sky/viewport daylight exposure inside shafts, mouths, and starwells. */
  skylightFactor: number;
  /** True when `carveM > 0` and `h < ctx.waterLevelM`. */
  flooded: boolean;
}

/** Allocates a reusable `CaveSample` scratch struct. */
export function createCaveSample(): CaveSample {
  return {
    carveM: 0,
    kind: 'none',
    theme: 'root-hall',
    skylightFactor: 0,
    flooded: false,
  };
}

export interface ProvinceCaveProfile {
  readonly theme: CaveTheme;
  /** Multiplier around 1.0 tuning winding tunnel threshold (`< 0.5` yields sparse caves). */
  readonly tunnelGain: number;
  /** Multiplier around 1.0 tuning deep cavern size (`cover >= 40 m`). */
  readonly cavernGain: number;
  /** Relative sinkhole probability multiplier (`> 1` in flat / wet provinces). */
  readonly sinkholeBias: number;
  /** Vertical compression factor for tunnels (`> 1` stretches vertically like canyon slots). */
  readonly verticalStretch: number;
}

const DEFAULT_PROFILE: ProvinceCaveProfile = {
  theme: 'root-hall',
  tunnelGain: 1.0,
  cavernGain: 1.0,
  sinkholeBias: 1.0,
  verticalStretch: 1.0,
};

const PROVINCE_CAVE_PROFILES: Readonly<Record<string, ProvinceCaveProfile>> = {
  redwold: {
    theme: 'root-hall',
    tunnelGain: 1.08,
    cavernGain: 1.02,
    sinkholeBias: 1.25,
    verticalStretch: 0.9,
  },
  'stillwater-pans': {
    theme: 'sea-cave',
    tunnelGain: 0.95,
    cavernGain: 0.88,
    sinkholeBias: 1.55,
    verticalStretch: 0.65,
  },
  'banded-reach': {
    theme: 'slot-cave',
    tunnelGain: 1.06,
    cavernGain: 0.85,
    sinkholeBias: 0.85,
    verticalStretch: 1.45,
  },
  'needle-sea': {
    theme: 'sea-cave',
    tunnelGain: 1.02,
    cavernGain: 0.95,
    sinkholeBias: 1.2,
    verticalStretch: 1.0,
  },
  'bloom-downs': {
    theme: 'root-hall',
    tunnelGain: 0.55,
    cavernGain: 0.45,
    sinkholeBias: 0.55,
    verticalStretch: 0.85,
  },
  'blue-shelf': {
    theme: 'ice-hollow',
    tunnelGain: 0.96,
    cavernGain: 1.1,
    sinkholeBias: 0.9,
    verticalStretch: 0.95,
  },
  'ember-breach': {
    theme: 'ember-tube',
    tunnelGain: 1.15,
    cavernGain: 1.12,
    sinkholeBias: 1.05,
    verticalStretch: 1.1,
  },
  'glow-fen': {
    theme: 'root-hall',
    tunnelGain: 1.0,
    cavernGain: 0.96,
    sinkholeBias: 1.35,
    verticalStretch: 0.8,
  },
  'amber-erg': {
    theme: 'undercroft',
    tunnelGain: 0.72,
    cavernGain: 0.78,
    sinkholeBias: 0.65,
    verticalStretch: 1.0,
  },
  'machine-coast': {
    theme: 'undercroft',
    tunnelGain: 0.8,
    cavernGain: 0.85,
    sinkholeBias: 0.75,
    verticalStretch: 1.0,
  },
};

export function caveProfileForProvinceId(id: string): ProvinceCaveProfile {
  // Own-key read only: `constructor`, `__proto__`, `toString` (or a non-string id) must not
  // resolve to an `Object.prototype` member masquerading as a profile.
  if (typeof id !== 'string' || !Object.hasOwn(PROVINCE_CAVE_PROFILES, id)) return DEFAULT_PROFILE;
  return PROVINCE_CAVE_PROFILES[id] ?? DEFAULT_PROFILE;
}

/** Tunnel lattice cell edge, metres (divides 64 m L0 tile by 2). */
export const TUNNEL_CELL_M = 32;
/** Low-frequency cavern lattice cell edge, metres (2 L0 tiles). */
export const CAVERN_CELL_M = 128;
/** Fine organic wall roughness lattice cell edge, metres (divides 64 m L0 tile by 4). */
export const CAVE_MOD_CELL_M = 16;
/** Parent-owned sinkhole / cave-mouth lattice cell edge, metres (`8` L0 tiles). */
export const ENTRANCE_CELL_M = 512;
/** Rare starwell observation shaft lattice cell edge, metres (`256` L0 tiles -> `~268 km^2`). */
export const STARWELL_CELL_M = 16_384;
/** Orthogonal builders' undercroft corridor grid spacing, metres (`8` L0 tiles). */
export const UNDERCROFT_GRID_M = 512;

export const MIN_ROCK_COVER_CAVERN_M = 40;
export const SURFACE_TAPER_OUTER_M = 8;
export const SURFACE_TAPER_INNER_M = 14;
export const FOUNDATION_TAPER_M = 6;
export const UNDERCROFT_WIDTH_M = 6;
export const UNDERCROFT_HEIGHT_M = 5;
export const STARWELL_MIN_RADIUS_M = 12;
export const STARWELL_MAX_RADIUS_M = 24;
export const MAX_ENTRANCE_RADIUS_M = STARWELL_MAX_RADIUS_M;

const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact

export interface CaveContext {
  readonly tunnelSeedA: number;
  readonly tunnelSeedB: number;
  readonly cavernSeed: number;
  readonly modSeed: number;
  readonly entranceSeed: number;
  readonly starwellSeed: number;
  readonly nameSeed: number;
  readonly tunnelPeriodS: number;
  readonly cavernPeriodS: number;
  readonly modPeriodS: number;
  readonly entrancePeriodS: number;
  readonly starwellPeriodS: number;
  readonly provinceProfiles: readonly ProvinceCaveProfile[];
  readonly maxSinkholeU32: number;
  readonly entranceCache: Map<string, CaveEntrance | null>;
  readonly starwellCache: Map<string, CaveEntrance | null>;
}

const caveContextCache = new WeakMap<RingContext, CaveContext>();

export function getCaveContext(ctx: RingContext): CaveContext {
  const existing = caveContextCache.get(ctx);
  if (existing) return existing;

  const baseSeed64 = deriveSeed(ctx.spec.seed, 'worldgen', ctx.spec.gen, 'caves');
  // Degenerate contexts (missing/non-array styles, holes, entries without `data`) fall back
  // to the default profile instead of throwing; valid styles map exactly as before.
  const styles: readonly ProvinceStyleEntry[] = Array.isArray(ctx.provinceStyles)
    ? ctx.provinceStyles
    : [];
  const provinceProfiles = styles.map((entry: ProvinceStyleEntry | undefined) =>
    caveProfileForProvinceId(entry?.data?.id as string),
  );
  // `Math.max(1, NaN)` is NaN, so a non-finite tile count must not reach the period maths.
  const tiles = Number.isFinite(ctx.tilesAround0) ? ctx.tilesAround0 : 0;
  // Base 512 m cell probability; max weighted by max(sinkholeBias) across province profiles.
  const baseProb = 0.24;
  const maxBias = 1.6;
  const maxSinkholeU32 = Math.floor(Math.min(1, baseProb * maxBias) * 0xffff_ffff);

  const built: CaveContext = {
    tunnelSeedA: seed32(deriveSeed(baseSeed64, 'tunnel-a')),
    tunnelSeedB: seed32(deriveSeed(baseSeed64, 'tunnel-b')),
    cavernSeed: seed32(deriveSeed(baseSeed64, 'cavern')),
    modSeed: seed32(deriveSeed(baseSeed64, 'mod')),
    entranceSeed: seed32(deriveSeed(baseSeed64, 'entrance')),
    starwellSeed: seed32(deriveSeed(baseSeed64, 'starwell')),
    nameSeed: seed32(deriveSeed(baseSeed64, 'id')),
    tunnelPeriodS: Math.max(1, tiles * 2),
    cavernPeriodS: Math.max(1, Math.floor(tiles / 2)),
    modPeriodS: Math.max(1, tiles * 4),
    entrancePeriodS: Math.max(1, Math.floor(tiles / 8)),
    starwellPeriodS: Math.max(1, Math.floor(tiles / 256)),
    provinceProfiles,
    maxSinkholeU32,
    entranceCache: new Map(),
    starwellCache: new Map(),
  };
  caveContextCache.set(ctx, built);
  return built;
}

/**
 * Splits arbitrary `(ts0, s)` into canonical wrapped `ts0` in `[0, tilesAround0)` and
 * local offset `s` in `[0, TILE_BASE_M)` without losing float64 precision on great rings.
 */
export function normaliseCaveTS(
  tilesAround0: number,
  ts0: number,
  s: number,
  out: [number, number],
): void {
  if (
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s)
  ) {
    out[0] = 0;
    out[1] = 0;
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
  let carry = 0;
  if (nS < 0 || nS >= TILE_BASE_M) {
    carry = Math.floor(nS * INV_TILE_BASE);
    nS -= carry * TILE_BASE_M;
    if (!Number.isFinite(nS) || nS < 0) {
      nS = 0;
    } else if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    }
  }
  if (carry !== 0) {
    const sum = nTs0 + carry;
    if (Number.isFinite(sum)) {
      nTs0 = sum;
    } else {
      nTs0 = floorMod(nTs0, tilesAround0) + floorMod(carry, tilesAround0);
    }
  }
  if (nTs0 < 0 || nTs0 >= tilesAround0) {
    nTs0 = floorMod(nTs0, tilesAround0);
  }
  out[0] = nTs0;
  out[1] = nS;
}

/** Exact wrapped lattice index `>= 0` and `[0, 1)` fractional offset for cell size dividing 64 m or multiple of 64 m. */
export function wrapCellCoord(
  nTs0: number,
  nS: number,
  tilesAround0: number,
  cellM: number,
  periodCells: number,
  out: [number, number],
): void {
  if (
    !Number.isFinite(nTs0) ||
    !Number.isFinite(nS) ||
    !Number.isFinite(cellM) ||
    cellM <= 0 ||
    !Number.isFinite(periodCells) ||
    periodCells <= 0
  ) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  let ix: number;
  let fx: number;
  if (cellM <= TILE_BASE_M) {
    const subCount = TILE_BASE_M / cellM;
    const sub = Math.floor(nS / cellM);
    const wrappedSub = sub >= subCount ? subCount - 1 : Math.max(sub, 0);
    ix = nTs0 * subCount + wrappedSub;
    fx = (nS - wrappedSub * cellM) / cellM;
  } else {
    const tileSpan = cellM / TILE_BASE_M;
    ix = Math.floor(nTs0 / tileSpan);
    const localTile = nTs0 - ix * tileSpan;
    fx = (localTile * TILE_BASE_M + nS) / cellM;
  }
  if (fx >= 1) {
    fx -= 1;
    ix += 1;
  } else if (fx < 0) {
    fx = 0;
  }
  if (ix < 0 || ix >= periodCells) {
    ix = floorMod(ix, periodCells);
  }
  // Double-check against tilesAround0 edge rounding
  void tilesAround0;
  out[0] = ix;
  out[1] = fx;
}
