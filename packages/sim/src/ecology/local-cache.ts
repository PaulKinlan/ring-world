// Zero-allocation O(1) cell-gradient, ring-seed, and exact-pose local sample memoization
// for `packages/sim/src/ecology/state.ts` (strictly 0-ULP bit-exact vs uncached evaluation).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  ECOLOGY_Q_MAX,
  type EcologyGrid,
  type SeasonForcing,
  sampleEcologyInto,
} from '@arcward/worldgen';
import {
  isEcologyNormSInOptionBWindow,
  isEcologyRingSterile,
  resolveEcologyOptionBBandPairs,
} from './option-b.ts';
import type { EcologyLocalSample } from './types.ts';

const Q16_INV = 1 / 65_536;
const DAMAGE_INV = 1 / ECOLOGY_Q_MAX;
const TWO_PI = 2 * Math.PI;

export interface EcologyLocalCache {
  mutationEpoch: number;
  cachedRing: RingSpec | null;
  ringC: number;
  ringTiles: number;
  ringHalfW: number;
  ringSterile: boolean;
  ringHasOptionB: boolean;
  cachedSeedRef: unknown;
  cachedSeedBaseUnit: number;
  cachedSeedPhaseUnit: number;
  cachedBiasPhaseQ16: number;
  cachedBiasRad: number;
  gradValid: boolean;
  gradCol: number;
  gradRow: number;
  gradStep: number;
  gradEpoch: number;
  gradS: number;
  gradU: number;
  poseValid: boolean;
  sampleStep: number;
  samplePhaseQ16: number;
  sampleEpoch: number;
  lastTs0: number;
  lastS: number;
  lastU: number;
}

export function createEcologyLocalCache(): EcologyLocalCache {
  return {
    mutationEpoch: 0,
    cachedRing: null,
    ringC: 0,
    ringTiles: 0,
    ringHalfW: 0,
    ringSterile: false,
    ringHasOptionB: false,
    cachedSeedRef: undefined,
    cachedSeedBaseUnit: 0,
    cachedSeedPhaseUnit: 0,
    cachedBiasPhaseQ16: -1,
    cachedBiasRad: 0,
    gradValid: false,
    gradCol: -1,
    gradRow: -1,
    gradStep: -1,
    gradEpoch: -1,
    gradS: 0,
    gradU: 0,
    poseValid: false,
    sampleStep: -1,
    samplePhaseQ16: -1,
    sampleEpoch: -1,
    lastTs0: Number.NaN,
    lastS: Number.NaN,
    lastU: Number.NaN,
  };
}

export function invalidateEcologySampleCache(cache: EcologyLocalCache): void {
  cache.mutationEpoch++;
  cache.gradValid = false;
  cache.poseValid = false;
}

function syncEcologyRingCache(cache: EcologyLocalCache, ring: RingSpec): void {
  if (cache.cachedRing === ring) return;
  cache.cachedRing = ring;
  cache.ringC = ring.circumferenceM;
  cache.ringTiles = cache.ringC / TILE_BASE_M;
  cache.ringHalfW = ring.widthM * 0.5;
  cache.ringSterile = isEcologyRingSterile(ring);
  cache.ringHasOptionB = !cache.ringSterile && resolveEcologyOptionBBandPairs(ring) > 0;
  cache.gradValid = false;
  cache.poseValid = false;
}

function computeNormS(
  C: number,
  tiles: number,
  validC: boolean,
  validTiles: boolean,
  pos: RingPos,
): number {
  if (!validC || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  if (pos.ts0 >= 0 && pos.ts0 < tiles && pos.s >= 0 && pos.s < C) {
    const rawS = (pos.ts0 === 0 ? 0 : pos.ts0) * TILE_BASE_M + (pos.s === 0 ? 0 : pos.s);
    if (rawS >= 0 && rawS < C) {
      return (rawS === 0 ? 0 : rawS) / C;
    }
    if (!Number.isFinite(rawS)) return 0;
    const sAbs = floorMod(rawS, C);
    return Number.isFinite(sAbs) ? sAbs / C : 0;
  }
  const wrappedTs0 = validTiles ? floorMod(pos.ts0, tiles) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + floorMod(pos.s, C);
  if (!Number.isFinite(rawS)) return 0;
  const sAbs = floorMod(rawS, C);
  return Number.isFinite(sAbs) ? sAbs / C : 0;
}

function computeNormU(halfW: number, validHalfW: boolean, pos: RingPos): number {
  return validHalfW && Number.isFinite(pos.u) ? Math.max(-1, Math.min(1, pos.u / halfW)) : 0;
}

/**
 * Normalizes `positions` into interleaved `(sNorm, uNorm)` pairs in `coords` (`0-ULP` parity
 * with uncached `resolveNormS` / `resolveNormU`), hoisting ring invariant checks out of the loop.
 */
export function writeNormalizedCoordsBatch(
  cache: EcologyLocalCache,
  ring: RingSpec,
  positions: readonly RingPos[],
  coords: Float32Array,
): void {
  syncEcologyRingCache(cache, ring);
  const n = positions.length;
  const C = cache.ringC;
  const tiles = cache.ringTiles;
  const halfW = cache.ringHalfW;
  const validC = Number.isFinite(C) && C > 0;
  const validTiles = Number.isFinite(tiles) && tiles > 0;
  const validHalfW = Number.isFinite(halfW) && halfW > 0;

  for (let i = 0; i < n; i++) {
    const pos = positions[i];
    const base = i * 2;
    if (!pos) {
      coords[base] = 0;
      coords[base + 1] = 0;
      continue;
    }
    coords[base] = computeNormS(C, tiles, validC, validTiles, pos);
    coords[base + 1] = computeNormU(halfW, validHalfW, pos);
  }
}

function hashSeedU32(seed: unknown): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn);
    const hi = Number((seed >> 32n) & 0xffff_ffffn);
    let h = (Math.imul(lo ^ hi ^ 0x9e37_79b9, 1_597_334_677) + 1) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
    return (h ^ (h >>> 13)) >>> 0 || 1;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    let h = (Math.imul((seed >>> 0) ^ 0x9e37_79b9, 1_597_334_677) + 1) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
    return (h ^ (h >>> 13)) >>> 0 || 1;
  }
  return 1;
}

function seedMigrationBiasCached(
  cache: EcologyLocalCache,
  seed: unknown,
  phaseQ16: number,
): number {
  if (cache.cachedSeedRef !== seed) {
    cache.cachedSeedRef = seed;
    const seedU32 = hashSeedU32(seed);
    cache.cachedSeedBaseUnit = (seedU32 & 0xffff) / 65_535;
    cache.cachedSeedPhaseUnit = ((seedU32 >>> 16) & 0xffff) / 65_535;
    cache.cachedBiasPhaseQ16 = -1;
  }
  if (cache.cachedBiasPhaseQ16 !== phaseQ16) {
    cache.cachedBiasPhaseQ16 = phaseQ16;
    const phaseRad = (phaseQ16 & 0xffff) * Q16_INV * TWO_PI;
    cache.cachedBiasRad =
      (cache.cachedSeedBaseUnit * 2 - 1) * 0.42 +
      Math.sin(phaseRad + cache.cachedSeedPhaseUnit * TWO_PI) * 0.13;
  }
  return cache.cachedBiasRad;
}

function cellHealthScore(grid: EcologyGrid, col: number, row: number): number {
  const { cols, rows, speciesCount } = grid.layout;
  if (cols <= 0 || rows <= 0 || speciesCount <= 0) return 0;
  const c = floorMod(col, cols);
  const r = Math.max(0, Math.min(rows - 1, row));
  const cell = c * rows + r;
  const base = cell * speciesCount;
  let bio = 0;
  for (let s = 0; s < speciesCount; s++) {
    bio += (grid.current[base + s] ?? 0) / ECOLOGY_Q_MAX;
  }
  const dmg = (grid.damageQ16[cell] ?? 0) * DAMAGE_INV;
  return bio * (1 - 0.75 * dmg);
}

export function stepNeedsLocalSampleRefresh(
  cache: EcologyLocalCache,
  grid: EcologyGrid,
  season: Readonly<SeasonForcing>,
  pos: Readonly<RingPos>,
): boolean {
  return !(
    cache.poseValid &&
    cache.sampleStep === grid.stepIndex &&
    cache.samplePhaseQ16 === season.phaseQ16 &&
    cache.sampleEpoch === cache.mutationEpoch &&
    Object.is(pos.ts0, cache.lastTs0) &&
    Object.is(pos.s, cache.lastS) &&
    Object.is(pos.u, cache.lastU)
  );
}

export function populateLocalSampleCached(
  cache: EcologyLocalCache,
  grid: EcologyGrid,
  ring: RingSpec,
  pos: RingPos,
  season: Readonly<SeasonForcing>,
  out: EcologyLocalSample,
  recordPose: boolean,
): EcologyLocalSample {
  syncEcologyRingCache(cache, ring);
  const C = cache.ringC;
  const tiles = cache.ringTiles;
  const halfW = cache.ringHalfW;
  const { cols, rows, speciesCount } = grid.layout;
  const sNorm = computeNormS(
    C,
    tiles,
    Number.isFinite(C) && C > 0,
    Number.isFinite(tiles) && tiles > 0,
    pos,
  );
  const uNorm = computeNormU(halfW, Number.isFinite(halfW) && halfW > 0, pos);

  out.stepIndex = grid.stepIndex;
  out.phaseQ16 = season.phaseQ16;
  out.tempDeltaC = season.tempDeltaC * 0.1;
  out.wetnessScale = season.wetnessScaleQ16 * Q16_INV;
  out.growthScale = season.growthScaleQ16 * Q16_INV;
  out.speciesCount = speciesCount;

  const col = Math.max(0, Math.min(cols - 1, Math.floor(sNorm * cols)));
  const row = Math.max(0, Math.min(rows - 1, Math.floor((uNorm + 1) * 0.5 * rows)));
  const cell = col * rows + row;
  const rawBiomeTempC = (grid.baseTempC[cell] ?? 140) * 0.1 + out.tempDeltaC;
  const rawBiomeWetness = (grid.baseWetnessQ16[cell] ?? 29_491) * DAMAGE_INV * out.wetnessScale;
  const sterile = cache.ringSterile;

  if (sterile || (cache.ringHasOptionB && isEcologyNormSInOptionBWindow(ring, sNorm))) {
    out.densities.fill(0);
    out.totalProducer = 0;
    out.totalConsumer = 0;
    out.totalBiomass = 0;
    out.damage = 0;
    out.dominantSpeciesId = null;
    out.dominantRole = null;
    out.dominantDensity = 0;
    out.migrationGradS = 0;
    out.migrationGradU = 0;
    out.seedMigrationBiasRad = 0;
    out.biomeTempC = Number.isFinite(rawBiomeTempC) ? rawBiomeTempC : 14;
    out.biomeWetness =
      sterile || !Number.isFinite(rawBiomeWetness) ? 0 : Math.max(0, Math.min(1, rawBiomeWetness));
  } else {
    sampleEcologyInto(grid, sNorm, uNorm, out.densities);
    if (out.densities.length > speciesCount) {
      out.densities.fill(0, speciesCount);
    }

    const dmgQ16 = grid.damageQ16[cell] ?? 0;
    let totalProducer = 0;
    let totalConsumer = 0;
    let domId: string | null = null;
    let domRole: EcologyLocalSample['dominantRole'] = null;
    let domDensity = 0;
    const species = grid.foodWeb.species;

    for (let i = 0; i < speciesCount; i++) {
      const d = out.densities[i] ?? 0;
      const sp = species[i];
      if (!sp) continue;
      if (sp.role === 'producer') totalProducer += d;
      else totalConsumer += d;
      if (d > domDensity) {
        domDensity = d;
        domId = sp.id;
        domRole = sp.role;
      }
    }

    if (
      !cache.gradValid ||
      cache.gradCol !== col ||
      cache.gradRow !== row ||
      cache.gradStep !== grid.stepIndex ||
      cache.gradEpoch !== cache.mutationEpoch
    ) {
      const rawGradS =
        cols > 1 ? cellHealthScore(grid, col + 1, row) - cellHealthScore(grid, col - 1, row) : 0;
      const rPlus = Math.min(rows - 1, row + 1);
      const rMinus = Math.max(0, row - 1);
      const spanU = rPlus - rMinus;
      const rawGradU =
        rows > 1 && spanU > 0
          ? (cellHealthScore(grid, col, rPlus) - cellHealthScore(grid, col, rMinus)) * (2 / spanU)
          : 0;
      cache.gradS = Math.max(-1, Math.min(1, rawGradS));
      cache.gradU = Math.max(-1, Math.min(1, rawGradU));
      cache.gradCol = col;
      cache.gradRow = row;
      cache.gradStep = grid.stepIndex;
      cache.gradEpoch = cache.mutationEpoch;
      cache.gradValid = true;
    }

    out.totalProducer = totalProducer;
    out.totalConsumer = totalConsumer;
    out.totalBiomass = totalProducer + totalConsumer;
    out.damage = dmgQ16 * DAMAGE_INV;
    out.dominantSpeciesId = domId;
    out.dominantRole = domRole;
    out.dominantDensity = domDensity;
    out.migrationGradS = cache.gradS;
    out.migrationGradU = cache.gradU;
    out.seedMigrationBiasRad = seedMigrationBiasCached(cache, grid.seed, season.phaseQ16);
    out.biomeTempC = Number.isFinite(rawBiomeTempC) ? rawBiomeTempC : 14;
    out.biomeWetness = Number.isFinite(rawBiomeWetness)
      ? Math.max(0, Math.min(1, rawBiomeWetness))
      : 0.45;
  }

  if (recordPose) {
    cache.sampleStep = grid.stepIndex;
    cache.samplePhaseQ16 = season.phaseQ16;
    cache.sampleEpoch = cache.mutationEpoch;
    cache.lastTs0 = pos.ts0;
    cache.lastS = pos.s;
    cache.lastU = pos.u;
    cache.poseValid = true;
  }
  return out;
}
