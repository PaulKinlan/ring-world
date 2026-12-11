// Deterministic ring-seeded volcanic fumarole steam plumes & geothermal hot-spring vents
// (`?flags=geothermal-plumes`, order 304). Zero per-frame allocations, wrap-safe across
// s = 0 / C on both Ringworlds and O'Neill Cylinders, strictly excludes Option B window strips
// (`isOneillWindowStrip`), and fast-skips with 0 draws on airless or wrecked worlds.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

export const GEOTHERMAL_PLUMES_FLAG = 'geothermal-plumes';
/** Runs after atmosphere (300) and valley-mist (302), before waterfalls (305) & clouds (310). */
export const GEOTHERMAL_PLUMES_PASS_ORDER = PASS_ORDER.atmosphere + 4; // 304
/** Hue-preserving linear HDR radiance cap for backlit geothermal steam billows. */
export const GEOTHERMAL_PLUMES_HDR_CAP = 1.85;

export const GEOTHERMAL_CELL_M = 768;
export const GEOTHERMAL_DEFAULT_DRAW_DIST_M = 4_000;
export const GEOTHERMAL_FADE_START_FRAC = 0.8; // 3.2 km fade start at 4.0 km max range
export const GEOTHERMAL_MAX_PUFFS = 320;

/** 8 floats = 32 bytes per packed rising steam billow puff (2 x vec4<f32>). */
export const GEOTHERMAL_PUFF_FLOATS = 8;
export const GEOTHERMAL_PUFF_BYTES = GEOTHERMAL_PUFF_FLOATS * 4;

export type GeothermalGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface CachedGeothermalVent {
  readonly ventS: number;
  readonly ventU: number;
  readonly vTs0: number;
  readonly vS: number;
  readonly groundH: number;
  readonly isVolcanic: boolean;
  readonly plumeHeightM: number;
  readonly puffCount: number;
  readonly driftCos: number;
  readonly driftSin: number;
  readonly riseRate: number;
  readonly ventPhase: number;
  readonly swirlSeeds: Float32Array;
}

const EMPTY_VENT: unique symbol = Symbol('empty-vent');

export interface GeothermalVentCache {
  ring: RingSpec | null;
  sampler: GeothermalGroundSampler | null;
  cellsAround: number;
  maxAllowedH: number;
  winValid: boolean;
  winCamCellS: number;
  winCamCellU: number;
  winMaxDist: number;
  winMinH: number;
  winMaxH: number;
  readonly cellMap: Map<number, CachedGeothermalVent | typeof EMPTY_VENT>;
  readonly winVents: CachedGeothermalVent[];
}

export interface GeothermalPackScratch {
  readonly instances: Float32Array;
  readonly cache?: GeothermalVentCache;
  lastCacheHit?: boolean;
  lastProbeCount?: number;
}

export interface GeothermalPlumesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
}

function createGeothermalVentCache(): GeothermalVentCache {
  return {
    ring: null,
    sampler: null,
    cellsAround: 0,
    maxAllowedH: Number.POSITIVE_INFINITY,
    winValid: false,
    winCamCellS: 0,
    winCamCellU: 0,
    winMaxDist: 0,
    winMinH: Number.POSITIVE_INFINITY,
    winMaxH: Number.NEGATIVE_INFINITY,
    cellMap: new Map(),
    winVents: [],
  };
}

export function createGeothermalPackScratch(
  maxPuffs: number = GEOTHERMAL_MAX_PUFFS,
): GeothermalPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxPuffs) * GEOTHERMAL_PUFF_FLOATS),
    cache: createGeothermalVentCache(),
    lastCacheHit: false,
    lastProbeCount: 0,
  };
}

export function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

export function hashVentCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure fast-skip gate: returns skip reason when geothermal steam plumes should issue `0` draws
 * (airless worlds `atmosphere.density <= 0.02`, or `condition === 'wrecked'`).
 */
export function geothermalPlumesSkipReason(
  ring: RingSpec | null | undefined,
): 'none' | 'uninhabitable' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.02) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  return 'none';
}

/**
 * Normalizes O'Neill Option B land+window pair count for geothermal plumes:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) -> `0`
 * - Explicit Option B (`bands >= 2`, even `6` -> `3`, odd `3` -> `3`) -> `windowBandPairCount(ring)`
 * - Defaulted Option B (`ends === 'caps'`, `generator === 'oneill-banded-v1'`, omitted/non-finite `bands`) -> `3` (`3L+3W`).
 */
export function geothermalPlumesOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const explicitPairs = windowBandPairCount(ring);
  if (explicitPairs > 0) return explicitPairs;
  if (
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

function isSNormInOptionBWindow(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  return floorMod(f * pairs, 1) >= 0.5;
}

/**
 * True when `worldS` falls inside an O'Neill Option B glass window strip (or within `marginM`
 * of a window/land seam), including defaulted `oneill-banded-v1` rings with omitted `bands`.
 */
export function isGeothermalInOneillWindow(
  ring: RingSpec | null | undefined,
  worldS: number,
  marginM = 60,
): boolean {
  const C = ring?.circumferenceM ?? 0;
  if (!ring || !Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return true;
  const pairs = geothermalPlumesOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const sNorm = floorMod(worldS, C) / C;
  if (isSNormInOptionBWindow(pairs, sNorm)) return true;
  if (Number.isFinite(marginM) && marginM > 0) {
    const dNorm = marginM / C;
    if (
      isSNormInOptionBWindow(pairs, sNorm + dNorm) ||
      isSNormInOptionBWindow(pairs, sNorm - dNorm)
    ) {
      return true;
    }
  }
  return false;
}

/** Multi-tile `RingPos` helper resolving `absS(pos)` across `ts0 * TILE_BASE_M + s`. */
export function isGeothermalPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
  marginM = 60,
): boolean {
  return isGeothermalInOneillWindow(ring, absS(pos), marginM);
}

/**
 * Deterministically evaluates & packs up to `GEOTHERMAL_MAX_PUFFS` rising backlit steam puffs
 * venting from volcanic highland shoulders & geothermal basins within `drawDistanceM` (default
 * 4.0 km) around `cam`. Zero heap allocations per call. Pass `plumeTimeS = 0` under
 * `reducedMotion` for exact static freeze.
 */
export function packGeothermalPlumesInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  plumeTimeS: number,
  scratch: GeothermalPackScratch,
  groundSampler: GeothermalGroundSampler = syntheticHeightAt,
): number {
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(300, Math.min(8_000, drawDistanceM))
    : GEOTHERMAL_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * GEOTHERMAL_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / GEOTHERMAL_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(50, ring.radiusM * 0.38) : Number.POSITIVE_INFINITY;
  const halfSafeW = W * 0.44;
  const safeTime = Number.isFinite(plumeTimeS) ? plumeTimeS : 0;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / GEOTHERMAL_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / GEOTHERMAL_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.36));

  const out = scratch.instances;
  const maxPuffs = Math.floor(out.length / GEOTHERMAL_PUFF_FLOATS);
  let count = 0;

  const bandPairs = geothermalPlumesOneillBandPairCount(ring);
  const canKeyCells = cellsAround <= 16_777_216 && Math.abs(camCellU) + radiusU < 268_435_456;
  const cache = canKeyCells ? scratch.cache : undefined;
  let cacheHit = false;
  let probes = 0;

  if (cache) {
    if (
      cache.ring !== ring ||
      cache.sampler !== groundSampler ||
      cache.cellsAround !== cellsAround ||
      cache.maxAllowedH !== maxAllowedH
    ) {
      cache.ring = ring;
      cache.sampler = groundSampler;
      cache.cellsAround = cellsAround;
      cache.maxAllowedH = maxAllowedH;
      cache.cellMap.clear();
      cache.winValid = false;
    }

    if (
      !cache.winValid ||
      cache.winCamCellS !== camCellS ||
      cache.winCamCellU !== camCellU ||
      cache.winMaxDist !== maxDist
    ) {
      cache.winVents.length = 0;
      let winMinH = Number.POSITIVE_INFINITY;
      let winMaxH = Number.NEGATIVE_INFINITY;

      for (let duCell = -radiusU; duCell <= radiusU; duCell++) {
        const cu = camCellU + duCell;
        const cellCenterU = (cu + 0.5) * GEOTHERMAL_CELL_M;
        if (Math.abs(cellCenterU) > halfSafeW + GEOTHERMAL_CELL_M * 0.5) continue;

        for (let dsCell = -radiusS; dsCell <= radiusS; dsCell++) {
          if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
          const cs = floorMod(camCellS + dsCell, cellsAround);
          const cellKey = cu * 16_777_216 + cs;
          let entry = cache.cellMap.get(cellKey);
          if (entry === undefined) {
            // ~26% of 768 m cells host a volcanic fumarole or hot-spring steam vent.
            const spawnU = hashToUnit(hashVentCell(seedU32, cs, cu, 23));
            if (spawnU >= 0.26) {
              entry = EMPTY_VENT;
            } else {
              const jx = hashToUnit(hashVentCell(seedU32, cs, cu, 41));
              const jy = hashToUnit(hashVentCell(seedU32, cs, cu, 59));
              const ventS = floorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
              const ventU = (cu + 0.15 + jy * 0.7) * GEOTHERMAL_CELL_M;
              if (Math.abs(ventU) > halfSafeW || isGeothermalInOneillWindow(ring, ventS, 60)) {
                entry = EMPTY_VENT;
              } else {
                const vTs0 = Math.floor(ventS / TILE_BASE_M);
                const vS = ventS - vTs0 * TILE_BASE_M;
                probes++;
                const groundH = groundSampler(ring, vTs0, vS, ventU);
                if (!Number.isFinite(groundH) || groundH <= 3.5 || groundH > maxAllowedH) {
                  entry = EMPTY_VENT;
                } else {
                  const isVolcanic = groundH >= 80.0;
                  const plumeHeightM =
                    (isVolcanic ? 58.0 : 34.0) +
                    hashToUnit(hashVentCell(seedU32, cs, cu, 73)) * 38.0;
                  const puffCount = 6 + (hashVentCell(seedU32, cs, cu, 89) % 4);
                  const driftYaw = hashToUnit(hashVentCell(seedU32, cs, cu, 101)) * Math.PI * 2;
                  const swirlSeeds = new Float32Array(puffCount);
                  for (let p = 0; p < puffCount; p++) {
                    swirlSeeds[p] = hashToUnit(hashVentCell(seedU32, cs, cu, 151 + p * 17));
                  }
                  entry = {
                    ventS,
                    ventU,
                    vTs0,
                    vS,
                    groundH,
                    isVolcanic,
                    plumeHeightM,
                    puffCount,
                    driftCos: Math.cos(driftYaw),
                    driftSin: Math.sin(driftYaw),
                    riseRate: 0.065 + hashToUnit(hashVentCell(seedU32, cs, cu, 113)) * 0.045,
                    ventPhase: hashToUnit(hashVentCell(seedU32, cs, cu, 131)),
                    swirlSeeds,
                  };
                }
              }
            }
            if (cache.cellMap.size >= 2048) {
              cache.cellMap.clear();
            }
            cache.cellMap.set(cellKey, entry);
          }

          if (entry !== EMPTY_VENT) {
            cache.winVents.push(entry);
            if (entry.groundH < winMinH) winMinH = entry.groundH;
            if (entry.groundH > winMaxH) winMaxH = entry.groundH;
          }
        }
      }

      cache.winValid = true;
      cache.winCamCellS = camCellS;
      cache.winCamCellU = camCellU;
      cache.winMaxDist = maxDist;
      cache.winMinH = winMinH;
      cache.winMaxH = winMaxH;
    } else {
      cacheHit = true;
    }

    scratch.lastCacheHit = cacheHit;
    scratch.lastProbeCount = probes;

    const vents = cache.winVents;
    const ventLen = vents.length;
    if (ventLen === 0 || cam.h - cache.winMaxH > maxDist || cache.winMinH - cam.h > maxDist) {
      return 0;
    }

    for (let vi = 0; vi < ventLen && count < maxPuffs; vi++) {
      const vent = vents[vi];
      if (!vent) continue;
      const vDs = deltaAlong(cam.ts0, cam.s, vent.vTs0, vent.vS, C);
      const vDu = vent.ventU - cam.u;
      const horizSq = vDs * vDs + vDu * vDu;
      if (horizSq > maxDistSq) continue;

      if (horizSq > 14_400) {
        const horiz = Math.sqrt(horizSq);
        if ((vDs * fwdS + vDu * fwdU) / horiz < coneCos) continue;
      }

      const dhBase = vent.groundH - cam.h;
      const dist3dSq = horizSq + dhBase * dhBase;
      if (dist3dSq > maxDistSq) continue;

      const dist3d = Math.sqrt(dist3dSq);
      const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
      if (distFade <= 0.015) continue;

      const {
        ventS,
        groundH,
        isVolcanic,
        plumeHeightM,
        puffCount,
        driftCos,
        driftSin,
        riseRate,
        ventPhase,
        swirlSeeds,
      } = vent;
      const driftMax = isVolcanic ? 26.0 : 16.0;
      const baseRad = isVolcanic ? 5.2 : 3.8;
      const radSlope = isVolcanic ? 15.5 : 10.5;
      const opScale = isVolcanic ? 0.56 : 0.44;

      for (let p = 0; p < puffCount && count < maxPuffs; p++) {
        const baseFrac = p / puffCount;
        const age = (baseFrac + ventPhase + safeTime * riseRate) % 1.0;
        const riseH = 2.0 + age * plumeHeightM;
        const driftDist = age * age * driftMax;
        const swirlSeed = swirlSeeds[p] ?? 0;
        const lateralWiggle =
          Math.sin(age * Math.PI * 2 + swirlSeed * 6.2831853) * (2.5 + age * 4.5);

        const puffOffsetS = driftCos * driftDist - driftSin * lateralWiggle;
        if (bandPairs > 0) {
          const puffS = floorMod(ventS + puffOffsetS, C);
          if (isGeothermalInOneillWindow(ring, puffS, 8)) continue;
        }
        const puffDs = vDs + puffOffsetS;
        const puffDu = vDu + driftSin * driftDist + driftCos * lateralWiggle;
        const puffH = groundH + riseH;
        const radiusM = baseRad + age * radSlope;

        const ageAlpha = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.58, 1.0, age));
        const opacity = ageAlpha * distFade * opScale;
        if (opacity <= 0.015) continue;

        const o = count * GEOTHERMAL_PUFF_FLOATS;
        out[o] = puffDs;
        out[o + 1] = puffDu;
        out[o + 2] = puffH;
        out[o + 3] = radiusM;
        out[o + 4] = opacity;
        out[o + 5] = age;
        out[o + 6] = swirlSeed;
        out[o + 7] = swirlSeed * 6.2831853 + age * (swirlSeed > 0.5 ? 1.4 : -1.4);
        count++;
      }
    }

    return count;
  }

  for (let duCell = -radiusU; duCell <= radiusU && count < maxPuffs; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * GEOTHERMAL_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + GEOTHERMAL_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxPuffs; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = floorMod(camCellS + dsCell, cellsAround);

      // ~26% of 768 m cells host a volcanic fumarole or hot-spring steam vent.
      const spawnU = hashToUnit(hashVentCell(seedU32, cs, cu, 23));
      if (spawnU >= 0.26) continue;

      const jx = hashToUnit(hashVentCell(seedU32, cs, cu, 41));
      const jy = hashToUnit(hashVentCell(seedU32, cs, cu, 59));
      const ventS = floorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
      const ventU = (cu + 0.15 + jy * 0.7) * GEOTHERMAL_CELL_M;
      if (Math.abs(ventU) > halfSafeW) continue;
      if (isGeothermalInOneillWindow(ring, ventS, 60)) continue;

      const vTs0 = Math.floor(ventS / TILE_BASE_M);
      const vS = ventS - vTs0 * TILE_BASE_M;
      const vDs = deltaAlong(cam.ts0, cam.s, vTs0, vS, C);
      const vDu = ventU - cam.u;
      const horizSq = vDs * vDs + vDu * vDu;
      if (horizSq > maxDistSq) continue;

      if (horizSq > 14_400) {
        const horiz = Math.sqrt(horizSq);
        if ((vDs * fwdS + vDu * fwdU) / horiz < coneCos) continue;
      }

      probes++;
      const groundH = groundSampler(ring, vTs0, vS, ventU);
      // Dry rocky highland ridges & geothermal terraces (> 3.5 m above water).
      if (!Number.isFinite(groundH) || groundH <= 3.5 || groundH > maxAllowedH) continue;

      const dhBase = groundH - cam.h;
      const dist3dSq = horizSq + dhBase * dhBase;
      if (dist3dSq > maxDistSq) continue;

      const dist3d = Math.sqrt(dist3dSq);
      const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
      if (distFade <= 0.015) continue;

      // Taller geyser-like plumes on volcanic shoulders (> 80 m), softer hot-spring steam in basins.
      const isVolcanic = groundH >= 80.0;
      const plumeHeightM =
        (isVolcanic ? 58.0 : 34.0) + hashToUnit(hashVentCell(seedU32, cs, cu, 73)) * 38.0;
      const puffCount = 6 + (hashVentCell(seedU32, cs, cu, 89) % 4); // 6..9 rising billows
      const driftYaw = hashToUnit(hashVentCell(seedU32, cs, cu, 101)) * Math.PI * 2;
      const driftCos = Math.cos(driftYaw);
      const driftSin = Math.sin(driftYaw);
      const riseRate = 0.065 + hashToUnit(hashVentCell(seedU32, cs, cu, 113)) * 0.045;
      const ventPhase = hashToUnit(hashVentCell(seedU32, cs, cu, 131));

      for (let p = 0; p < puffCount && count < maxPuffs; p++) {
        const baseFrac = p / puffCount;
        // Continuous rising conveyor cycle in [0..1) per puff; freezes cleanly when safeTime = 0.
        const age = (baseFrac + ventPhase + safeTime * riseRate) % 1.0;
        const riseH = 2.0 + age * plumeHeightM;
        const driftDist = age * age * (isVolcanic ? 26.0 : 16.0);
        const swirlSeed = hashToUnit(hashVentCell(seedU32, cs, cu, 151 + p * 17));
        const lateralWiggle =
          Math.sin(age * Math.PI * 2 + swirlSeed * 6.2831853) * (2.5 + age * 4.5);

        const puffOffsetS = driftCos * driftDist - driftSin * lateralWiggle;
        const puffS = floorMod(ventS + puffOffsetS, C);
        if (isGeothermalInOneillWindow(ring, puffS, 8)) continue;
        const puffDs = vDs + puffOffsetS;
        const puffDu = vDu + driftSin * driftDist + driftCos * lateralWiggle;
        const puffH = groundH + riseH;
        // Expanding buoyant billow radius (physical metres, ZERO camera-distance shrinking!).
        const radiusM = (isVolcanic ? 5.2 : 3.8) + age * (isVolcanic ? 15.5 : 10.5);

        // Smooth fade-in right above the vent mouth and dissipation at plume top.
        const ageAlpha = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.58, 1.0, age));
        const opacity = ageAlpha * distFade * (isVolcanic ? 0.56 : 0.44);
        if (opacity <= 0.015) continue;

        const o = count * GEOTHERMAL_PUFF_FLOATS;
        // posRadius: ds, du, absH, physical radiusM
        out[o] = puffDs;
        out[o + 1] = puffDu;
        out[o + 2] = puffH;
        out[o + 3] = radiusM;
        // meta: opacity, age [0..1], swirlSeed [0..1], rotAngleRad
        out[o + 4] = opacity;
        out[o + 5] = age;
        out[o + 6] = swirlSeed;
        out[o + 7] = swirlSeed * 6.2831853 + age * (swirlSeed > 0.5 ? 1.4 : -1.4);
        count++;
      }
    }
  }

  scratch.lastCacheHit = cacheHit;
  scratch.lastProbeCount = probes;
  return count;
}
