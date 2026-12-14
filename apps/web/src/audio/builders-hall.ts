// Spatial proximity detector driving `#1569` Builders' Hall metallic reverb (`hallResonance` in
// `@arcward/audio` `soundscape`) from `@arcward/worldgen` ruins, monuments/stations, and undercrofts.
// Cached per tile / 48 m movement for microsecond 10 Hz polls (`0` overhead on bare `/`, strict `0` in vacuum).
import {
  absS,
  deltaPosS,
  floorMod,
  type ModelSite,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import type { CaveEntrance, CaveSample, RingContext, TransitStation } from '@arcward/worldgen';
import { isOneillOptionBWindowStrip, safeSNorm } from './world-probe.ts';

const MODEL_SITE_TILE_LEVEL = 2;
const STATION_SCAN_RADIUS_M = 180;
const ENTRANCE_SCAN_RADIUS_M = 120;
const CACHE_MOVE_THRESHOLD_M = 48;
const MAX_LOCAL_CACHED_SITES = 128;

export interface BuildersHallQueries {
  readonly modelSitesFor?: (key: TileKey) => readonly ModelSite[];
  readonly stationsNear?: (pos: RingPos, radiusM: number) => readonly TransitStation[];
  readonly caveEntrancesNear?: (pos: RingPos, radiusM: number) => readonly CaveEntrance[];
  readonly sampleCave?: (pos: RingPos, groundH: number, out: CaveSample) => boolean;
}

export interface WorldgenBuildersHallModule {
  readonly ringContext: (spec: RingSpec) => RingContext;
  readonly modelSitesFor?: (
    ctx: RingContext,
    key: TileKey,
  ) => { readonly sites: readonly ModelSite[] };
  readonly stationsNear?: (
    ctx: RingContext,
    pos: RingPos,
    radiusM: number,
  ) => readonly TransitStation[];
  readonly caveEntrancesNear?: (
    ctx: RingContext,
    centre: RingPos,
    radiusM: number,
  ) => readonly CaveEntrance[];
  readonly baseFoundationHeightAt?: (
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    groundH: number,
  ) => number;
  readonly caveSampleInto?: (
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    h: number,
    surfaceH: number,
    foundationH: number,
    out: CaveSample,
  ) => void;
}

export interface BuildersHallCache {
  ringSpec: RingSpec | null;
  tileKey: string;
  sites: ModelSite[];
  hasStationScan: boolean;
  lastScanPos: RingPos;
  stations: TransitStation[];
  entrances: CaveEntrance[];
  caveScratch: CaveSample;
}

export interface BuildersHallProbeInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly airDensity?: number;
  readonly airThicknessM?: number;
  readonly groundH?: number;
  readonly queries?: BuildersHallQueries | null;
  readonly cache?: BuildersHallCache;
}

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

function smoothFalloff(distM: number, innerM: number, outerM: number): number {
  if (!Number.isFinite(distM) || !(outerM > innerM)) return 0;
  if (distM <= innerM) return 1;
  if (distM >= outerM) return 0;
  const t = 1 - (distM - innerM) / (outerM - innerM);
  return t * t * (3 - 2 * t);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function posDistance3dM(circ: number, a: Readonly<RingPos>, b: Readonly<RingPos>): number {
  const ds =
    Number.isFinite(circ) && circ > 0
      ? deltaPosS(a, b, circ)
      : (b.ts0 - a.ts0) * TILE_BASE_M + (b.s - a.s);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.hypot(ds, du, dh);
}

/** Allocates a reusable spatial query cache for 10 Hz `computeBuildersHallResonance` polls. */
export function createBuildersHallCache(): BuildersHallCache {
  return {
    ringSpec: null,
    tileKey: '',
    sites: [],
    hasStationScan: false,
    lastScanPos: { ts0: 0, s: 0, u: 0, h: 0 },
    stations: [],
    entrances: [],
    caveScratch: {
      carveM: 0,
      kind: 'none',
      theme: 'root-hall',
      skylightFactor: 0,
      flooded: false,
    },
  };
}

/** Wraps `@arcward/worldgen` helpers into a ring-cached `BuildersHallQueries` seam. */
export function createWorldgenBuildersHallQueries(
  worldgen: WorldgenBuildersHallModule,
  spec: RingSpec,
  existingCtx?: RingContext,
): BuildersHallQueries {
  const ctx = existingCtx && existingCtx.spec === spec ? existingCtx : worldgen.ringContext(spec);
  return {
    modelSitesFor: worldgen.modelSitesFor
      ? (key) => worldgen.modelSitesFor?.(ctx, key)?.sites ?? []
      : undefined,
    stationsNear: worldgen.stationsNear
      ? (pos, radiusM) => worldgen.stationsNear?.(ctx, pos, radiusM) ?? []
      : undefined,
    caveEntrancesNear: worldgen.caveEntrancesNear
      ? (pos, radiusM) => worldgen.caveEntrancesNear?.(ctx, pos, radiusM) ?? []
      : undefined,
    sampleCave:
      worldgen.caveSampleInto && worldgen.baseFoundationHeightAt
        ? (pos, groundH, out) => {
            const fh = worldgen.baseFoundationHeightAt?.(ctx, pos.ts0, pos.s, pos.u, groundH);
            if (fh === undefined || !Number.isFinite(fh)) return false;
            worldgen.caveSampleInto?.(ctx, pos.ts0, pos.s, pos.u, pos.h, groundH, fh, out);
            return true;
          }
        : undefined,
  };
}

function resetCacheIfRingChanged(cache: BuildersHallCache, spec: RingSpec): void {
  if (cache.ringSpec === spec) return;
  cache.ringSpec = spec;
  cache.tileKey = '';
  cache.sites.length = 0;
  cache.hasStationScan = false;
  cache.stations.length = 0;
  cache.entrances.length = 0;
}

function refreshSiteNeighborhood(
  spec: RingSpec,
  pos: RingPos,
  queries: BuildersHallQueries,
  cache?: BuildersHallCache,
): readonly ModelSite[] {
  if (!queries.modelSitesFor) return [];
  const circ = spec.circumferenceM;
  const edgeM = tileEdgeM(MODEL_SITE_TILE_LEVEL);
  const around = tilesAround(MODEL_SITE_TILE_LEVEL, circ);
  if (!(edgeM > 0) || !(around > 0)) return [];

  const rawS = absS(pos);
  let centerTs: number;
  if (Number.isFinite(rawS)) {
    centerTs = floorMod(Math.floor(rawS / edgeM), around);
  } else {
    const tilesPerEdge = edgeM / TILE_BASE_M;
    const aroundTiles0 = around * tilesPerEdge;
    const wrappedTs0 = floorMod(pos.ts0, aroundTiles0);
    const wrappedS = floorMod(pos.s, around * edgeM);
    centerTs = floorMod(Math.floor((wrappedTs0 * TILE_BASE_M + wrappedS) / edgeM), around);
  }
  const centerTu = Math.floor(pos.u / edgeM);
  if (!Number.isFinite(centerTs) || !Number.isFinite(centerTu)) return [];
  const keyStr = `${centerTs}:${centerTu}`;

  if (cache && cache.tileKey === keyStr) {
    return cache.sites;
  }

  const out: ModelSite[] = cache ? cache.sites : [];
  out.length = 0;
  for (let ds = -1; ds <= 1; ds++) {
    const ts = floorMod(centerTs + ds, around);
    for (let du = -1; du <= 1; du++) {
      const tu = centerTu + du;
      let tileSites: readonly ModelSite[] = [];
      try {
        const res = queries.modelSitesFor({ level: MODEL_SITE_TILE_LEVEL, ts, tu });
        if (Array.isArray(res)) tileSites = res;
      } catch {
        continue;
      }
      for (let i = 0; i < tileSites.length && out.length < MAX_LOCAL_CACHED_SITES; i++) {
        const site = tileSites[i];
        if (!site || (site.modelKind !== 'ruin' && site.modelKind !== 'station')) continue;
        out.push(site);
      }
    }
  }
  if (cache) cache.tileKey = keyStr;
  return out;
}

function refreshNearbyStructures(
  circ: number,
  pos: RingPos,
  queries: BuildersHallQueries,
  cache?: BuildersHallCache,
): { stations: readonly TransitStation[]; entrances: readonly CaveEntrance[] } {
  if (
    cache?.hasStationScan &&
    posDistance3dM(circ, cache.lastScanPos, pos) < CACHE_MOVE_THRESHOLD_M
  ) {
    return { stations: cache.stations, entrances: cache.entrances };
  }

  let stations: readonly TransitStation[] = [];
  if (queries.stationsNear) {
    try {
      const res = queries.stationsNear(pos, STATION_SCAN_RADIUS_M);
      if (Array.isArray(res)) stations = res;
    } catch {
      stations = [];
    }
  }
  let entrances: readonly CaveEntrance[] = [];
  if (queries.caveEntrancesNear) {
    try {
      const res = queries.caveEntrancesNear(pos, ENTRANCE_SCAN_RADIUS_M);
      if (Array.isArray(res)) entrances = res;
    } catch {
      entrances = [];
    }
  }

  if (cache) {
    cache.lastScanPos.ts0 = pos.ts0;
    cache.lastScanPos.s = pos.s;
    cache.lastScanPos.u = pos.u;
    cache.lastScanPos.h = pos.h;
    cache.hasStationScan = true;

    cache.stations.length = 0;
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      if (st) cache.stations.push(st);
    }
    cache.entrances.length = 0;
    for (let i = 0; i < entrances.length; i++) {
      const en = entrances[i];
      if (en) cache.entrances.push(en);
    }
    return { stations: cache.stations, entrances: cache.entrances };
  }
  return { stations, entrances };
}

/**
 * Computes Builders' Hall metallic acoustic resonance in `[0, 1]` from nearby model-site ruins/monuments,
 * buried undercroft transit stations, and subterranean undercroft/starwell chambers. Returns `0` in vacuum.
 */
export function computeBuildersHallResonance(input: BuildersHallProbeInput): number {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !input.spec ||
    typeof input.spec !== 'object' ||
    Array.isArray(input.spec)
  ) {
    return 0;
  }
  const { spec, pos, queries, cache } = input;
  if (!isFinitePos(pos)) return 0;

  const density = input.airDensity ?? spec.atmosphere?.density;
  if (!Number.isFinite(density) || density <= 0.005) return 0;

  const h = pos.h;
  if (
    input.airThicknessM !== undefined &&
    Number.isFinite(input.airThicknessM) &&
    input.airThicknessM > 0 &&
    h >= input.airThicknessM
  ) {
    return 0;
  }

  const circ = spec.circumferenceM;
  let maxResonance = 0;

  // 0. Closed O'Neill cylinder architectural hull reflections: hemispherical axial end-cap
  // bulkheads (`|u| -> widthM / 2`) and Option B structural glass-strip mullions near ground.
  if (spec.ends === 'caps') {
    const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
    if (halfW > 0) {
      const distToCapM = Math.max(0, halfW - Math.abs(pos.u));
      const capContrib = 0.72 * smoothFalloff(distToCapM, 35, 260);
      if (capContrib > maxResonance) maxResonance = capContrib;
    }
    if (Number.isFinite(circ) && circ > 0) {
      const sNorm = safeSNorm(pos.ts0, pos.s, circ);
      if (isOneillOptionBWindowStrip(spec, sNorm)) {
        const agl =
          input.groundH !== undefined && Number.isFinite(input.groundH)
            ? Math.max(0, h - input.groundH)
            : Math.max(0, h);
        const windowContrib = 0.52 * smoothFalloff(agl, 6, 48);
        if (windowContrib > maxResonance) maxResonance = windowContrib;
      }
    }
  }

  if (!queries || typeof queries !== 'object' || Array.isArray(queries)) {
    return clamp01(maxResonance);
  }
  if (cache) resetCacheIfRingChanged(cache, spec);

  // 1. Model-site ruins & monumental builder stations in the cached local 256 m tile neighborhood.
  const sites = refreshSiteNeighborhood(spec, pos, queries, cache);
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    if (!site || !isFinitePos(site.pos)) continue;
    const scale = Number.isFinite(site.scale) ? Math.max(0.5, Math.min(3, site.scale)) : 1;
    const peakGain = site.modelKind === 'station' ? 0.95 : 0.82;
    const innerM = 12 * scale;
    const outerM = (site.modelKind === 'station' ? 46 : 38) * scale;
    const dist = posDistance3dM(circ, pos, site.pos);
    const contrib = peakGain * smoothFalloff(dist, innerM, outerM);
    if (contrib > maxResonance) maxResonance = contrib;
  }

  // 2. Transit vaults (buried-undercroft strongest, rim-terminal & surface-hub concourses gentler) + cave shafts.
  const { stations, entrances } = refreshNearbyStructures(circ, pos, queries, cache);
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    if (!st) continue;
    if (st.kind === 'buried-undercroft' && isFinitePos(st.vaultPos)) {
      const dVault = posDistance3dM(circ, pos, st.vaultPos);
      const contrib = smoothFalloff(dVault, 24, 115);
      if (contrib > maxResonance) maxResonance = contrib;
      if (isFinitePos(st.surfacePos)) {
        const dCollar = posDistance3dM(circ, pos, st.surfacePos);
        const collarContrib = 0.55 * smoothFalloff(dCollar, 8, 36);
        if (collarContrib > maxResonance) maxResonance = collarContrib;
      }
    } else if (isFinitePos(st.surfacePos)) {
      const dSurface = posDistance3dM(circ, pos, st.surfacePos);
      const peakGain = st.kind === 'rim-terminal' ? 0.78 : 0.68;
      const contrib = peakGain * smoothFalloff(dSurface, 16, 72);
      if (contrib > maxResonance) maxResonance = contrib;
    }
  }

  for (let i = 0; i < entrances.length; i++) {
    const en = entrances[i];
    if (!en || !isFinitePos(en.pos)) continue;
    if (en.theme !== 'undercroft' && en.kind !== 'starwell') continue;
    const r = Number.isFinite(en.radiusM) && en.radiusM > 0 ? en.radiusM : 16;
    const dEn = posDistance3dM(circ, pos, en.pos);
    const contrib = 0.76 * smoothFalloff(dEn, r * 0.65, r * 2.4 + 22);
    if (contrib > maxResonance) maxResonance = contrib;
  }

  // 3. Direct subterranean undercroft / starwell cave floor sampling when below terrain.
  if (
    queries.sampleCave &&
    input.groundH !== undefined &&
    Number.isFinite(input.groundH) &&
    input.groundH - h > 1.2
  ) {
    const out = cache ? cache.caveScratch : createBuildersHallCache().caveScratch;
    let sampled = false;
    try {
      sampled = queries.sampleCave(pos, input.groundH, out);
    } catch {
      sampled = false;
    }
    if (
      sampled &&
      Number.isFinite(out.carveM) &&
      out.carveM > 0 &&
      (out.theme === 'undercroft' || out.kind === 'undercroft' || out.kind === 'starwell')
    ) {
      const carveFactor = clamp01(out.carveM / 3.5);
      const peakGain = out.theme === 'undercroft' || out.kind === 'undercroft' ? 0.96 : 0.84;
      const contrib = peakGain * (0.45 + 0.55 * carveFactor);
      if (contrib > maxResonance) maxResonance = contrib;
    }
  }

  return clamp01(maxResonance);
}
