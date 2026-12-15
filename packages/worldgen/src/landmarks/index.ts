// Deterministic query for sculpted 3D Hero Landmarks (monoliths, portals, trailhead spires)
// inside @arcward/worldgen (docs/tasks/worldgen-hero-landmark-sites.md, #5375).
// Matches `packages/render/src/hero-landmarks/placement.ts` lattice, hashing, slope relief,
// and O'Neill Option B glass window exclusion using pure arithmetic + @arcward/detmath only.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { dsqrt } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { groundAndWaterAt, heightAt } from '../terrain/layers.ts';
import { emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';

/** Lattice cell size (metres), matching `HERO_LANDMARK_CELL_M` in `@arcward/render`. */
export const HERO_LANDMARK_SITE_CELL_M = 768;

/** Default horizontal query radius (metres) used by arrival & approach helpers. */
export const HERO_LANDMARK_DEFAULT_QUERY_RADIUS_M = 2_400;

/** Maximum supported horizontal query radius (metres). */
export const HERO_LANDMARK_MAX_QUERY_RADIUS_M = 8_000;

/** Number of deterministic monument archetypes (`monolith`, `portal`, `spire`). */
export const HERO_LANDMARK_SITE_ARCHETYPE_COUNT = 3;

/** Maximum spawn-passing cells cached per `RingContext` (matches `walking.ts` discipline). */
export const HERO_LANDMARK_CELL_CACHE_LIMIT = 4_096;

const DEFAULT_MAX_RESULTS = 32;
const WINDOW_MARGIN_M = 32;
const SPAWN_THRESHOLD = 0.24;
const RELIEF_OFFSET_M = 32;
const MAX_RELIEF_SLOPE = 0.68;
const MIN_ELEVATION_ABOVE_WATER_M = 1.8;
const OVERLOOK_BAND_ABOVE_WATER_M = 30.0;
const RIDGE_TOLERANCE_M = 2.5;
const TWO_PI = 6.283185307179586;

export type HeroLandmarkArchetype = 0 | 1 | 2;
export type HeroLandmarkKind = 'monolith' | 'portal' | 'spire';

const ARCHETYPE_KINDS: readonly HeroLandmarkKind[] = ['monolith', 'portal', 'spire'];

export interface HeroLandmarkSite {
  readonly id: string;
  readonly cellS: number;
  readonly cellU: number;
  readonly archetype: HeroLandmarkArchetype;
  readonly kind: HeroLandmarkKind;
  readonly pos: RingPos;
  readonly scale: number;
  readonly heightScale: number;
  readonly yawRad: number;
  readonly distanceM: number;
}

interface CachedHeroLandmark {
  readonly id: string;
  readonly cellS: number;
  readonly cellU: number;
  readonly archetype: HeroLandmarkArchetype;
  readonly kind: HeroLandmarkKind;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly scale: number;
  readonly heightScale: number;
  readonly yawRad: number;
}

interface HeroLandmarkCache {
  readonly cellsAround: number;
  readonly actualCellS: number;
  readonly seedU32: number;
  readonly maxAllowedH: number;
  readonly halfSafeW: number;
  readonly cylScale: number;
  readonly bandPairs: number;
  readonly phasePad: number;
  readonly minGroundH: number;
  readonly overlookMaxH: number;
  readonly cells: Map<number | string, CachedHeroLandmark | null>;
}

const CACHE_U_OFFSET = 1_000_000;
const CACHE_MAX_PACKED_CELLS_AROUND = 4_294_967_296;
const landmarkCaches = new WeakMap<RingContext, HeroLandmarkCache>();

function getLandmarkCache(ctx: RingContext, C: number, W: number): HeroLandmarkCache {
  let entry = landmarkCaches.get(ctx);
  if (!entry) {
    const ring = ctx.spec;
    const cellsAround = Math.max(1, Math.round(C / HERO_LANDMARK_SITE_CELL_M));
    const isCylinder = ring.ends === 'caps';
    const bandPairs = resolveHeroLandmarkBandPairs(ring);
    entry = {
      cellsAround,
      actualCellS: C / cellsAround,
      seedU32: ringSeedToU32(ring.seed),
      maxAllowedH: isCylinder ? Math.max(40, ring.radiusM * 0.42) : Number.POSITIVE_INFINITY,
      halfSafeW: W * 0.44,
      cylScale: isCylinder ? 0.72 : 1.0,
      bandPairs,
      phasePad: bandPairs > 0 ? 0.015 + (WINDOW_MARGIN_M / C) * bandPairs : 0,
      minGroundH: ctx.waterLevelM + MIN_ELEVATION_ABOVE_WATER_M,
      overlookMaxH: ctx.waterLevelM + OVERLOOK_BAND_ABOVE_WATER_M,
      cells: new Map(),
    };
    landmarkCaches.set(ctx, entry);
  }
  return entry;
}

function landmarkCacheKey(cellsAround: number, cs: number, cu: number): number | string {
  // Exact packed signed safe integer (max |key| ~4.29e15 <= Number.MAX_SAFE_INTEGER),
  // staying in Smi range near the ring equator (small |cu|) with zero collision.
  if (
    cu >= -CACHE_U_OFFSET &&
    cu < CACHE_U_OFFSET &&
    cs >= 0 &&
    cs < cellsAround &&
    cellsAround <= CACHE_MAX_PACKED_CELLS_AROUND
  ) {
    return cu * cellsAround + cs;
  }
  return `${cs}:${cu}`;
}

function storeLandmarkCell(
  cells: Map<number | string, CachedHeroLandmark | null>,
  key: number | string,
  value: CachedHeroLandmark | null,
): void {
  if (cells.size >= HERO_LANDMARK_CELL_CACHE_LIMIT) {
    const oldest = cells.keys().next().value;
    if (oldest !== undefined) cells.delete(oldest);
  }
  cells.set(key, value);
}

/** Clears cached hero landmark cells for `ctx` (internal test/bench helper). */
export function clearHeroLandmarkCacheForTest(ctx: RingContext): void {
  landmarkCaches.delete(ctx);
}

/** Returns the number of cached hero landmark cells held for `ctx` (internal test helper). */
export function heroLandmarkCacheSizeForTest(ctx: RingContext): number {
  return landmarkCaches.get(ctx)?.cells.size ?? 0;
}

function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

function hashLandmarkCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function wrapAbsS(ts0: number, s: number, circumferenceM: number): number {
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const mod = floorMod(raw, circumferenceM);
    return mod === 0 ? 0 : mod;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || !(tilesAround > 0)) return 0;
  const tsPart = floorMod(ts0, tilesAround) * TILE_BASE_M;
  const sPart = floorMod(s, circumferenceM);
  const combined = tsPart + sPart;
  const wrapped = Number.isFinite(combined)
    ? floorMod(combined, circumferenceM)
    : floorMod(tsPart, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

function shortestDeltaS(fromAbsS: number, toAbsS: number, circumferenceM: number): number {
  const diff = toAbsS - fromAbsS;
  let d: number;
  if (diff === 0) {
    d = 0;
  } else if (diff > 0 && diff < circumferenceM) {
    d = diff;
  } else if (diff < 0 && diff > -circumferenceM) {
    const wrapped = diff + circumferenceM;
    d = wrapped >= circumferenceM ? 0 : wrapped;
  } else {
    d = floorMod(diff, circumferenceM);
  }
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

/**
 * Resolves alternating Land/Window band pairs on an O'Neill Option B cylinder
 * (handles even `bands: 6` -> 3, odd `bands: 3` -> 3, and omitted `bands` on
 * `generator: 'oneill-banded-v1'` -> 3; Option A `bands: 1` and open rings -> 0).
 */
export function resolveHeroLandmarkBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || spec.ends !== 'caps') return 0;
  const bands = spec.bands;
  if (bands === undefined) {
    const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
    return gen === 'oneill-banded-v1' ? 3 : 0;
  }
  if (typeof bands !== 'number' || !Number.isFinite(bands) || bands < 2) return 0;
  const rounded = Math.round(bands);
  return rounded % 2 === 0 ? rounded / 2 : rounded;
}

function isWorldSInOneillWindow(
  ring: RingSpec,
  worldS: number,
  marginM = WINDOW_MARGIN_M,
): boolean {
  const bandPairs = resolveHeroLandmarkBandPairs(ring);
  if (bandPairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return false;
  const phasePad = 0.015 + (Math.max(0, marginM) / C) * bandPairs;
  const sNorm = floorMod(worldS, C) / C;
  const phase = floorMod(sNorm * bandPairs, 1);
  return phase >= 0.5 - phasePad || phase < phasePad || phase > 1 - phasePad;
}

/**
 * Multi-tile wrap-safe check testing whether a monument `RingPos` falls on an O'Neill Option B
 * recessed glass window strip or retaining-wall seam.
 */
export function isHeroLandmarkPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
  marginM = WINDOW_MARGIN_M,
): boolean {
  if (!ring || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  return isWorldSInOneillWindow(ring, wrapAbsS(pos.ts0, pos.s, ring.circumferenceM), marginM);
}

/**
 * Queries deterministic Hero Landmark monuments (monoliths, portals, trailhead spires)
 * within `radiusM` horizontally around `pos`, filtered for dry gentle terrain and O'Neill
 * Option B safety, ordered nearest-first up to `maxResults`.
 */
export function heroLandmarksNear(
  ctx: RingContext,
  pos: RingPos,
  radiusM = HERO_LANDMARK_DEFAULT_QUERY_RADIUS_M,
  maxResults = DEFAULT_MAX_RESULTS,
): HeroLandmarkSite[] {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || !pos || typeof pos !== 'object') return [];
  const ring = ctx.spec;
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return [];
  }
  const safeRadius = Number.isFinite(radiusM)
    ? Math.max(0, Math.min(HERO_LANDMARK_MAX_QUERY_RADIUS_M, radiusM))
    : 0;
  const safeMaxResults = Number.isFinite(maxResults) ? Math.max(0, Math.floor(maxResults)) : 0;
  if (safeRadius <= 0 || safeMaxResults <= 0) return [];

  const maxRadiusSq = safeRadius * safeRadius;
  const cache = getLandmarkCache(ctx, C, W);
  const {
    cellsAround,
    actualCellS,
    seedU32,
    maxAllowedH,
    halfSafeW,
    cylScale,
    bandPairs,
    phasePad,
    minGroundH,
    overlookMaxH,
    cells,
  } = cache;

  const camAbsS = wrapAbsS(pos.ts0, pos.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(pos.u / HERO_LANDMARK_SITE_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(safeRadius / actualCellS) + 1);
  const radiusU = Math.ceil(safeRadius / HERO_LANDMARK_SITE_CELL_M) + 1;

  let waterScratch: WaterInfo | null = null;
  const out: HeroLandmarkSite[] = [];
  const halfCellU = HERO_LANDMARK_SITE_CELL_M * 0.5;
  const maxCenterU = halfSafeW + halfCellU;
  const promoteThreshold = HERO_LANDMARK_CELL_CACHE_LIMIT >> 1;
  const skipAntipode = cellsAround <= radiusS * 2 && cellsAround % 2 === 0;
  const maxDsCell = skipAntipode ? radiusS - 1 : radiusS;
  const noWrap = camCellS - radiusS >= 0 && camCellS + maxDsCell < cellsAround;
  const spawnSalt = Math.imul(11, 0xc2b2ae3d) >>> 0;

  for (let duCell = -radiusU; duCell <= radiusU; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * HERO_LANDMARK_SITE_CELL_M;
    if (Math.abs(cellCenterU) > maxCenterU) continue;
    const rowSpawnSeed = (seedU32 ^ (Math.imul(cu | 0, 0x85ebca77) >>> 0) ^ spawnSalt) >>> 0;

    for (let dsCell = -radiusS; dsCell <= maxDsCell; dsCell++) {
      const rawCs = camCellS + dsCell;
      const cs = noWrap ? rawCs : floorMod(rawCs, cellsAround);

      const spawnH = hashU32((rowSpawnSeed ^ (Math.imul(cs | 0, 0x9e3779b1) >>> 0)) >>> 0);
      if (hashToUnit(spawnH) >= SPAWN_THRESHOLD) continue;

      const jx = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 23));
      const jy = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 37));
      const rawWorldS = (cs + 0.12 + jx * 0.76) * actualCellS;
      const worldS = rawWorldS > 0 && rawWorldS < C ? rawWorldS : floorMod(rawWorldS, C);
      const worldU = (cu + 0.12 + jy * 0.76) * HERO_LANDMARK_SITE_CELL_M;
      if (Math.abs(worldU) > halfSafeW) continue;
      if (bandPairs > 0 && Number.isFinite(worldS)) {
        const sNorm = floorMod(worldS, C) / C;
        const phase = floorMod(sNorm * bandPairs, 1);
        if (phase >= 0.5 - phasePad || phase < phasePad || phase > 1 - phasePad) continue;
      }

      const ds = shortestDeltaS(camAbsS, worldS, C);
      const du = worldU - pos.u;
      const horizSq = ds * ds + du * du;
      if (!(horizSq <= maxRadiusSq)) continue;

      const key = landmarkCacheKey(cellsAround, cs, cu);
      let cached = cells.get(key);
      if (cached !== undefined) {
        if (cells.size > promoteThreshold) {
          cells.delete(key);
          cells.set(key, cached);
        }
      } else {
        const lTs0 = Math.floor(worldS / TILE_BASE_M);
        const lS = worldS - lTs0 * TILE_BASE_M;
        if (waterScratch === null) waterScratch = emptyWaterInfo();

        const groundH = groundAndWaterAt(ctx, lTs0, lS, worldU, waterScratch);
        if (
          waterScratch.kind !== 0 ||
          !Number.isFinite(groundH) ||
          groundH <= minGroundH ||
          groundH > maxAllowedH
        ) {
          storeLandmarkCell(cells, key, null);
          continue;
        }

        const rawN = heightAt(ctx, lTs0, lS + RELIEF_OFFSET_M, worldU);
        const rawS = heightAt(ctx, lTs0, lS - RELIEF_OFFSET_M, worldU);
        const rawE = heightAt(ctx, lTs0, lS, worldU + RELIEF_OFFSET_M);
        const rawW = heightAt(ctx, lTs0, lS, worldU - RELIEF_OFFSET_M);
        const hN = Number.isFinite(rawN) ? rawN : groundH;
        const hS = Number.isFinite(rawS) ? rawS : groundH;
        const hE = Number.isFinite(rawE) ? rawE : groundH;
        const hW = Number.isFinite(rawW) ? rawW : groundH;

        const avgNeighbor = 0.25 * (hN + hS + hE + hW);
        const maxSlope = Math.max(
          Math.abs(hN - hS) * (1 / (RELIEF_OFFSET_M * 2)),
          Math.abs(hE - hW) * (1 / (RELIEF_OFFSET_M * 2)),
        );
        if (
          maxSlope > MAX_RELIEF_SLOPE ||
          !(groundH >= avgNeighbor - RIDGE_TOLERANCE_M || groundH <= overlookMaxH)
        ) {
          storeLandmarkCell(cells, key, null);
          continue;
        }

        const archHash = hashLandmarkCell(seedU32, cs, cu, 53);
        const archetype = (archHash % HERO_LANDMARK_SITE_ARCHETYPE_COUNT) as HeroLandmarkArchetype;
        const kind = ARCHETYPE_KINDS[archetype] as HeroLandmarkKind;
        const yawRad = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 67)) * TWO_PI;
        const scaleU = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 83));
        const heightU = hashToUnit(hashLandmarkCell(seedU32, cs, cu, 97));

        cached = {
          id: `hero:${kind}:${cs}:${cu}`,
          cellS: cs,
          cellU: cu,
          archetype,
          kind,
          ts0: lTs0,
          s: lS,
          u: worldU,
          h: groundH,
          scale: (0.85 + scaleU * 0.55) * cylScale,
          heightScale: (0.88 + heightU * 0.44) * cylScale,
          yawRad,
        };
        storeLandmarkCell(cells, key, cached);
      }

      if (cached === null) continue;
      out.push({
        id: cached.id,
        cellS: cached.cellS,
        cellU: cached.cellU,
        archetype: cached.archetype,
        kind: cached.kind,
        pos: { ts0: cached.ts0, s: cached.s, u: cached.u, h: cached.h },
        scale: cached.scale,
        heightScale: cached.heightScale,
        yawRad: cached.yawRad,
        distanceM: dsqrt(horizSq),
      });
    }
  }

  out.sort((a, b) => a.distanceM - b.distanceM || a.cellS - b.cellS || a.cellU - b.cellU);
  if (out.length > safeMaxResults) out.length = safeMaxResults;
  return out;
}

/** Returns the nearest valid Hero Landmark within `maxRadiusM` of `pos`, or `null`. */
export function nearestHeroLandmark(
  ctx: RingContext,
  pos: RingPos,
  maxRadiusM = HERO_LANDMARK_DEFAULT_QUERY_RADIUS_M,
): HeroLandmarkSite | null {
  return heroLandmarksNear(ctx, pos, maxRadiusM, 1)[0] ?? null;
}
