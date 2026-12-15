// Incremental creature despawn & herd-materialization helpers for `packages/sim/src/fauna/local-window.ts`.
import {
  floorMod,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import type { FaunaCatalog, FaunaSpecies } from '@arcward/worldgen';
import { faunaHypot2 } from './det-trig.ts';
import { isTerrestrialFaunaPlan, sampleTerrestrialGroundSlopeInto } from './ground-slope.ts';
import { isFaunaWindowStripS, resolveFaunaOptionBBandPairs } from './option-b.ts';
import { type FaunaGroundCache, writeNormalizedTileS } from './steering.ts';
import { deltaPosSFast } from './steering-ts.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DESPAWN_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
  type FaunaSeasonQuarter,
} from './types.ts';
import {
  type FaunaWasmResidency,
  flushFaunaGroundCacheIfResident,
  markFaunaCreaturesMutated,
} from './wasm-residency.ts';

const TWO_PI = 2 * Math.PI;
const TILE_M = TILE_BASE_M;
const ACTIVE_RADIUS_SQ = FAUNA_ACTIVE_RADIUS_M * FAUNA_ACTIVE_RADIUS_M;
const DESPAWN_RADIUS_SQ = FAUNA_DESPAWN_RADIUS_M * FAUNA_DESPAWN_RADIUS_M;

export function mixSeed(seed: number, salt: number): number {
  let h = (Math.imul(seed ^ salt, 1_597_334_677) + 1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0 || 1;
}

export function hashSeedU32(seed: unknown): number {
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

export function classifyFaunaSeasonQuarter(phase: number): FaunaSeasonQuarter {
  const p = Number.isFinite(phase) ? floorMod(phase, 1) : 0;
  if (p < 0.25) return 'spring-bloom';
  if (p < 0.5) return 'summer-peak';
  if (p < 0.75) return 'autumn-drift';
  return 'winter-refuge';
}

export function hasValidLightConfig(light: RingSpec['light'] | undefined): boolean {
  if (!light) return false;
  if (light.kind === 'squares') return light.plates != null;
  if (light.kind === 'orbital') return light.orbit != null;
  if (light.kind === 'artificial') return light.artificial != null;
  return false;
}

export function wrapPosModRing(pos: Readonly<RingPos>, circumferenceM: number, out: RingPos): void {
  const tiles = tilesAround(0, circumferenceM);
  let ts0 = Number.isFinite(pos.ts0) && tiles > 0 ? floorMod(pos.ts0, tiles) : 0;
  let s = Number.isFinite(pos.s) ? pos.s : 0;
  if (s < 0 || s >= TILE_BASE_M) {
    const carry = Math.floor(s / TILE_BASE_M);
    s = floorMod(s, TILE_BASE_M);
    if (Number.isFinite(carry) && tiles > 0) ts0 = floorMod(ts0 + carry, tiles);
  }
  out.ts0 = Number.isFinite(ts0) ? ts0 : 0;
  out.s = Number.isFinite(s) ? s : 0;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
}

export function createCreatureBuffer(): FaunaCreatureBuffer {
  return {
    capacity: FAUNA_MAX_CREATURES,
    count: 0,
    ts0: new Float64Array(FAUNA_MAX_CREATURES),
    s: new Float32Array(FAUNA_MAX_CREATURES),
    u: new Float64Array(FAUNA_MAX_CREATURES),
    h: new Float32Array(FAUNA_MAX_CREATURES),
    velS: new Float32Array(FAUNA_MAX_CREATURES),
    velU: new Float32Array(FAUNA_MAX_CREATURES),
    velH: new Float32Array(FAUNA_MAX_CREATURES),
    yawRad: new Float32Array(FAUNA_MAX_CREATURES),
    gaitPhase: new Float32Array(FAUNA_MAX_CREATURES),
    speciesId: new Uint16Array(FAUNA_MAX_CREATURES),
    behaviorId: new Uint8Array(FAUNA_MAX_CREATURES),
    herdIndex: new Uint16Array(FAUNA_MAX_CREATURES),
    seed: new Uint32Array(FAUNA_MAX_CREATURES),
    groundSlopeS: new Float32Array(FAUNA_MAX_CREATURES),
    groundSlopeU: new Float32Array(FAUNA_MAX_CREATURES),
  };
}

export function createHerdBuffer(): ActiveHerdBuffer {
  return {
    count: 0,
    anchorTs0: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorU: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    baseH: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    headingRad: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    targetCount: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    speciesId: new Uint16Array(FAUNA_MAX_ACTIVE_HERDS),
    seed: new Uint32Array(FAUNA_MAX_ACTIVE_HERDS),
    materialized: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    fleeTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    beckonTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
  };
}

export function createFaunaMaterializeGuard(): FaunaMaterializeGuard {
  return {
    valid: false,
    anchorTs0: 0,
    anchorS: 0,
    anchorU: 0,
    minMarginM: 0,
    accEntityDispM: 0,
    maxEntitySpeedMps: 45,
  };
}

export function canSkipMaterializeGuard(
  guard: FaunaMaterializeGuard,
  ring: RingSpec,
  playerPos: Readonly<RingPos>,
  totalTs0: number,
  movedCells: boolean,
  dtS: number,
): boolean {
  if (movedCells || !guard.valid) return false;
  guard.accEntityDispM += guard.maxEntitySpeedMps * dtS;
  const pDs = deltaPosSFast(
    guard.anchorTs0,
    guard.anchorS,
    playerPos.ts0,
    playerPos.s,
    ring.circumferenceM,
    ring.circumferenceM * 0.5,
    totalTs0,
    totalTs0 * 0.5,
  );
  const pDu = playerPos.u - guard.anchorU;
  const pDisp = pDs === 0 && pDu === 0 ? 0 : faunaHypot2(pDs, pDu);
  return pDisp + guard.accEntityDispM < guard.minMarginM;
}

/** Fast toroidal `s` delta assuming normalized `ts0 in [0, totalTs0)` and finite `s`. */
export function fastDeltaPosS(
  pTs0: number,
  pS: number,
  qTs0: number,
  qS: number,
  halfTiles: number,
  totalTs0: number,
): number {
  let dt = qTs0 - pTs0;
  if (dt > halfTiles) dt -= totalTs0;
  else if (dt < -halfTiles) dt += totalTs0;
  return dt * TILE_M + (qS - pS);
}

export function swapWithLastCreature(
  buf: FaunaCreatureBuffer,
  cache: FaunaGroundCache,
  dst: number,
  last: number,
): void {
  if (dst !== last) {
    buf.ts0[dst] = buf.ts0[last] as number;
    buf.s[dst] = buf.s[last] as number;
    buf.u[dst] = buf.u[last] as number;
    buf.h[dst] = buf.h[last] as number;
    buf.velS[dst] = buf.velS[last] as number;
    buf.velU[dst] = buf.velU[last] as number;
    buf.velH[dst] = buf.velH[last] as number;
    buf.yawRad[dst] = buf.yawRad[last] as number;
    buf.gaitPhase[dst] = buf.gaitPhase[last] as number;
    buf.speciesId[dst] = buf.speciesId[last] as number;
    buf.behaviorId[dst] = buf.behaviorId[last] as number;
    buf.herdIndex[dst] = buf.herdIndex[last] as number;
    buf.seed[dst] = buf.seed[last] as number;
    if (buf.groundSlopeS && buf.groundSlopeU) {
      buf.groundSlopeS[dst] = buf.groundSlopeS[last] as number;
      buf.groundSlopeU[dst] = buf.groundSlopeU[last] as number;
    }
    cache.groundH[dst] = cache.groundH[last] as number;
    cache.lastSampleS[dst] = cache.lastSampleS[last] as number;
    cache.lastSampleU[dst] = cache.lastSampleU[last] as number;
    cache.hasGround[dst] = cache.hasGround[last] as number;
  }
  if (buf.groundSlopeS && buf.groundSlopeU) {
    buf.groundSlopeS[last] = 0;
    buf.groundSlopeU[last] = 0;
  }
  cache.hasGround[last] = 0;
}

export interface FaunaMaterializeGuard {
  valid: boolean;
  anchorTs0: number;
  anchorS: number;
  anchorU: number;
  minMarginM: number;
  accEntityDispM: number;
  maxEntitySpeedMps: number;
}

export function materializeAndCullWindow(
  catalog: FaunaCatalog,
  herds: ActiveHerdBuffer,
  buf: FaunaCreatureBuffer,
  groundCache: FaunaGroundCache,
  activeGround: Ground | null,
  waterLevelM: number,
  ring: RingSpec,
  playerPos: Readonly<RingPos>,
  cachedTotalTs0?: number,
  cachedOptBPairs?: number,
  residency?: FaunaWasmResidency | null,
  guard?: FaunaMaterializeGuard | null,
): void {
  const totalTs0 =
    cachedTotalTs0 !== undefined && cachedTotalTs0 > 0
      ? cachedTotalTs0
      : tilesAround(0, ring.circumferenceM);
  const halfTiles = totalTs0 * 0.5;
  const pTs0 = playerPos.ts0;
  const pS = playerPos.s;
  const pU = playerPos.u;

  let flushedCache = false;
  let mutated = false;
  let minMarginM = guard ? FAUNA_DESPAWN_RADIUS_M : 0;
  let i = 0;
  const bufTs0 = buf.ts0;
  const bufS = buf.s;
  const bufU = buf.u;
  while (i < buf.count) {
    const du = (bufU[i] as number) - pU;
    if (du >= -FAUNA_DESPAWN_RADIUS_M && du <= FAUNA_DESPAWN_RADIUS_M) {
      const ds = fastDeltaPosS(
        pTs0,
        pS,
        bufTs0[i] as number,
        bufS[i] as number,
        halfTiles,
        totalTs0,
      );
      const dSq = ds * ds + du * du;
      if (dSq <= DESPAWN_RADIUS_SQ) {
        if (guard && minMarginM > 0) {
          const thresh = FAUNA_DESPAWN_RADIUS_M - minMarginM;
          if (thresh <= 0 || dSq > thresh * thresh) {
            const margin = FAUNA_DESPAWN_RADIUS_M - Math.hypot(ds, du);
            if (margin < minMarginM) minMarginM = Math.max(margin, 0);
          }
        }
        i++;
        continue;
      }
    }
    if (!flushedCache) {
      flushFaunaGroundCacheIfResident(residency);
      flushedCache = true;
    }
    mutated = true;
    const last = --buf.count;
    swapWithLastCreature(buf, groundCache, i, last);
  }

  const optBActive =
    (cachedOptBPairs !== undefined ? cachedOptBPairs : resolveFaunaOptionBBandPairs(ring)) > 0;
  const hCount = herds.count;
  const hAnchorTs0 = herds.anchorTs0;
  const hAnchorS = herds.anchorS;
  const hAnchorU = herds.anchorU;
  const hMat = herds.materialized;
  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const du = (hAnchorU[hIdx] as number) - pU;
    if (hMat[hIdx]) {
      if (du < -FAUNA_DESPAWN_RADIUS_M || du > FAUNA_DESPAWN_RADIUS_M) {
        hMat[hIdx] = 0;
        continue;
      }
      const ds = fastDeltaPosS(
        pTs0,
        pS,
        hAnchorTs0[hIdx] as number,
        hAnchorS[hIdx] as number,
        halfTiles,
        totalTs0,
      );
      const dSq = ds * ds + du * du;
      if (dSq > DESPAWN_RADIUS_SQ) {
        hMat[hIdx] = 0;
      } else if (guard && minMarginM > 0) {
        const thresh = FAUNA_DESPAWN_RADIUS_M - minMarginM;
        if (thresh <= 0 || dSq > thresh * thresh) {
          const margin = FAUNA_DESPAWN_RADIUS_M - Math.hypot(ds, du);
          if (margin < minMarginM) minMarginM = Math.max(margin, 0);
        }
      }
      continue;
    }
    const duAbs = du < 0 ? -du : du;
    if (buf.count >= buf.capacity) {
      if (guard && minMarginM > 0) {
        const ds = fastDeltaPosS(
          pTs0,
          pS,
          hAnchorTs0[hIdx] as number,
          hAnchorS[hIdx] as number,
          halfTiles,
          totalTs0,
        );
        if (ds * ds + du * du <= ACTIVE_RADIUS_SQ) {
          minMarginM = 0;
        }
      }
      continue;
    }
    if (duAbs > FAUNA_ACTIVE_RADIUS_M) {
      if (guard && minMarginM > 0 && duAbs - FAUNA_ACTIVE_RADIUS_M < minMarginM) {
        const ds = fastDeltaPosS(
          pTs0,
          pS,
          hAnchorTs0[hIdx] as number,
          hAnchorS[hIdx] as number,
          halfTiles,
          totalTs0,
        );
        const margin = Math.hypot(ds, du) - FAUNA_ACTIVE_RADIUS_M;
        if (margin < minMarginM) minMarginM = Math.max(margin, 0);
      }
      continue;
    }
    const ds = fastDeltaPosS(
      pTs0,
      pS,
      hAnchorTs0[hIdx] as number,
      hAnchorS[hIdx] as number,
      halfTiles,
      totalTs0,
    );
    const dSq = ds * ds + du * du;
    if (dSq > ACTIVE_RADIUS_SQ) {
      if (guard && minMarginM > 0) {
        const thresh = FAUNA_ACTIVE_RADIUS_M + minMarginM;
        if (dSq < thresh * thresh) {
          const margin = Math.hypot(ds, du) - FAUNA_ACTIVE_RADIUS_M;
          if (margin < minMarginM) minMarginM = Math.max(margin, 0);
        }
      }
      continue;
    }

    hMat[hIdx] = 1;
    minMarginM = 0;
    const spId = herds.speciesId[hIdx] as number;
    const sp = catalog.species[spId] as FaunaSpecies | undefined;
    if (!sp) continue;

    if (!flushedCache) {
      flushFaunaGroundCacheIfResident(residency);
      flushedCache = true;
    }
    mutated = true;

    const targetN = herds.targetCount[hIdx] as number;
    const baseSeed = herds.seed[hIdx] as number;
    const heading = herds.headingRad[hIdx] as number;
    const baseH = herds.baseH[hIdx] as number;
    const spreadM = Math.max(4, sp.bodyLengthM * 2.5);
    const checkCreatureGlass = optBActive && sp.bodyPlan !== 'glider';
    const anchorTs0 = herds.anchorTs0[hIdx] as number;
    const anchorS = herds.anchorS[hIdx] as number;
    const anchorU = herds.anchorU[hIdx] as number;
    const isGlider = sp.bodyPlan === 'glider';
    const isTerrestrial = isTerrestrialFaunaPlan(sp.bodyPlan);
    const waterRefM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
    const maxU = Math.max(
      8,
      (Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 1e6) - 4,
    );
    const initBehavior =
      sp.bodyPlan === 'shoaler'
        ? FAUNA_BEHAVIOR_ID.swim
        : isGlider
          ? FAUNA_BEHAVIOR_ID.glide
          : sp.bodyPlan === 'construct'
            ? FAUNA_BEHAVIOR_ID.patrol
            : FAUNA_BEHAVIOR_ID.roam;
    const vx = Math.cos(heading) * sp.cruiseSpeedMps;
    const vz = Math.sin(heading) * sp.cruiseSpeedMps;

    // Sample glider anchor terrain once per herd (~5x fewer spawn probes on boundary crossings).
    let gliderAnchorGh = Number.NaN;
    let hasGliderAnchorGh = false;
    if (isGlider && activeGround) {
      gliderAnchorGh = activeGround.heightAt(anchorTs0, anchorS, anchorU);
      hasGliderAnchorGh = Number.isFinite(gliderAnchorGh);
    }

    for (let m = 0; m < targetN && buf.count < buf.capacity; m++) {
      const slot = buf.count++;
      const cSeed = mixSeed(baseSeed, m + 1);
      const ang = ((cSeed & 0xffff) / 65536) * TWO_PI;
      const rad = (((cSeed >>> 16) & 0xffff) / 65536) * spreadM;
      let rawS = anchorS + Math.cos(ang) * rad;
      if (checkCreatureGlass && isFaunaWindowStripS(ring, anchorTs0 * TILE_M + rawS)) {
        rawS = anchorS;
      }
      writeNormalizedTileS(buf.ts0, buf.s, slot, anchorTs0, rawS, totalTs0);
      const ts0 = buf.ts0[slot] as number;
      const normS = buf.s[slot] as number;
      const cU = anchorU + Math.sin(ang) * rad;
      let spawnH = baseH;
      let cachedGround = 0;
      if (buf.groundSlopeS && buf.groundSlopeU) {
        buf.groundSlopeS[slot] = 0;
        buf.groundSlopeU[slot] = 0;
      }
      if (isGlider) {
        if (hasGliderAnchorGh) {
          spawnH = Math.max(gliderAnchorGh, waterLevelM) + 22;
          groundCache.groundH[slot] = gliderAnchorGh;
          groundCache.lastSampleS[slot] = anchorS;
          groundCache.lastSampleU[slot] = anchorU;
          cachedGround = 1;
        }
      } else if (activeGround) {
        const gh = activeGround.heightAt(ts0, normS, cU);
        if (Number.isFinite(gh)) {
          if (sp.bodyPlan === 'shoaler') spawnH = Math.min(gh + 1, waterLevelM - 0.1);
          else spawnH = Math.max(gh, waterLevelM);
          groundCache.groundH[slot] = gh;
          groundCache.lastSampleS[slot] = normS;
          groundCache.lastSampleU[slot] = cU;
          cachedGround = 1;
          if (isTerrestrial) {
            sampleTerrestrialGroundSlopeInto(
              activeGround,
              ts0,
              normS,
              cU,
              gh,
              waterRefM,
              totalTs0,
              maxU,
              buf.groundSlopeS,
              buf.groundSlopeU,
              slot,
            );
          }
        }
      }
      buf.u[slot] = cU;
      buf.h[slot] = spawnH;
      groundCache.hasGround[slot] = cachedGround;
      buf.velS[slot] = vx;
      buf.velU[slot] = vz;
      buf.velH[slot] = 0;
      buf.yawRad[slot] = heading;
      buf.gaitPhase[slot] = ((cSeed & 0xff) / 256) * TWO_PI;
      buf.speciesId[slot] = spId;
      buf.behaviorId[slot] = initBehavior;
      buf.herdIndex[slot] = hIdx;
      buf.seed[slot] = cSeed;
    }
  }

  if (mutated) {
    markFaunaCreaturesMutated(residency, true);
  }
  if (guard) {
    guard.anchorTs0 = pTs0;
    guard.anchorS = pS;
    guard.anchorU = pU;
    guard.minMarginM = mutated ? 0 : minMarginM;
    guard.accEntityDispM = 0;
    guard.valid = !mutated && minMarginM > 0;
  }
}
