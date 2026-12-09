// Deterministic wrap-safe placement for Ringworld / No Man's Sky Aerial Boost-Gate Race
// Hoops & Checkpoint Energy Arches (`?flags=race-hoops`, order 412 = PASS_ORDER.clouds + 102).
// Uses warm-frame 0-probe terrain caching, O'Neill Option B glass window exclusion via
// `windowBandPairCount`, full 32-bit salted PRNG (`mixHashU32`), and 0 heap allocations.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating aerial boost-gate race hoops & checkpoint energy arches. */
export const RACE_HOOPS_FLAG = 'race-hoops';

/** Pass order: unused slot `PASS_ORDER.clouds + 102 = 412` (< `PASS_ORDER.resolve` 800). */
export const RACE_HOOPS_PASS_ORDER = PASS_ORDER.clouds + 102; // 412

/** Wrap-safe slalom circuit grid spacing (metres). */
export const RACE_HOOPS_CELL_M = 896;
/** Maximum visible aerial checkpoint hoops drawn in 1 single instanced call. */
export const RACE_HOOPS_MAX_COUNT = 28;
/** Ring segments (16) + 4 emitter chevron fins = 120 verts per instanced hoop. */
export const RACE_HOOPS_RING_SEGMENTS = 16;
export const RACE_HOOPS_CHEVRON_FINS = 4;
export const RACE_HOOPS_VERTS_PER_INSTANCE =
  (RACE_HOOPS_RING_SEGMENTS + RACE_HOOPS_CHEVRON_FINS) * 6; // 120
/** 3 x vec4<f32> = 48 bytes per packed race hoop instance. */
export const RACE_HOOPS_INSTANCE_FLOATS = 12;
export const RACE_HOOPS_INSTANCE_BYTES = RACE_HOOPS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes uniform block. */
export const RACE_HOOPS_UNIFORM_FLOATS = 16;
export const RACE_HOOPS_UNIFORM_BYTES = RACE_HOOPS_UNIFORM_FLOATS * 4;
/** Camera depth below datum treated as subterranean (0-draw skip). */
export const RACE_HOOPS_UNDERGROUND_H_M = -12;
/** WCAG-calm translucent peak alpha cap for holographic boost arches. */
export const RACE_HOOPS_MAX_ALPHA = 0.56;

export type RaceHoopsGroundSampler = (ring: RingSpec, absSCoord: number, uM: number) => number;

export function defaultRaceHoopsGroundSampler(
  ring: RingSpec,
  absSCoord: number,
  uM: number,
): number {
  const C = ring.circumferenceM;
  const wrapped = Number.isFinite(C) && C > 0 ? floorMod(absSCoord, C) : absSCoord;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export type RaceHoopsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'wrecked'
  | 'underground'
  | 'no-hoops'
  | 'zero-viewport';

export interface RaceHoopsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: RaceHoopsSkipReason;
  usedF16: boolean;
  cacheHit: boolean;
  probesThisFrame: number;
}

interface CachedHoopSlot {
  worldAbsS: number;
  worldU: number;
  centerH: number;
  hoopRadiusM: number;
  headingRad: number;
  phase01: number;
  pulseFreq: number;
  gateMix: number;
}

/** Reusable warm cache eliminating ground probes when camera remains inside the same grid cell. */
export class RaceHoopsCellCache {
  ring: RingSpec | null = null;
  sampler: RaceHoopsGroundSampler | null = null;
  camCellS = Number.NaN;
  camCellU = Number.NaN;
  spawnChance = -1;
  count = 0;
  readonly slots: CachedHoopSlot[];

  constructor() {
    this.slots = Array.from({ length: RACE_HOOPS_MAX_COUNT }, () => ({
      worldAbsS: 0,
      worldU: 0,
      centerH: 0,
      hoopRadiusM: 0,
      headingRad: 0,
      phase01: 0,
      pulseFreq: 0,
      gateMix: 0,
    }));
  }

  invalidate(): void {
    this.ring = null;
    this.sampler = null;
    this.camCellS = Number.NaN;
    this.camCellU = Number.NaN;
    this.spawnChance = -1;
    this.count = 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  const c = Math.min(hi, Math.max(lo, v));
  return c === 0 ? 0 : c;
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = Math.imul((h ^ salt) >>> 0, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x706c6179;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Excludes O'Neill Option B transparent glass window strips (`windowBandPairCount(ring) >= 1`)
 * with an angular safety margin scaled around the hoop radius.
 */
export function isRaceHoopInOneillWindow(ring: RingSpec, absSCoord: number, radiusM = 28): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015 / Math.max(1, pairs * 0.35) + Math.max(0, radiusM * 1.4) / circM;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - margin)) return true;
  if (isOneillWindowStrip(ring, sNorm + margin)) return true;
  return false;
}

export function raceHoopsSkipReason(
  ring: RingSpec | null | undefined,
  active = true,
  viewH = 0,
): RaceHoopsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (Number.isFinite(viewH) && viewH < RACE_HOOPS_UNDERGROUND_H_M) return 'underground';
  return 'ok';
}

export interface PackRaceHoopsOptions {
  readonly minDistM?: number;
  readonly maxDistM?: number;
  readonly spawnChance?: number;
}

export interface PackRaceHoopsResult {
  count: number;
  cacheHit: boolean;
  probes: number;
}

/**
 * Deterministically packs up to `RACE_HOOPS_MAX_COUNT` aerial boost-gate race hoops into `out`
 * (`0` heap allocations per call; `0` height probes on warm cell cache hit).
 */
export function packRaceHoopsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: RaceHoopsGroundSampler,
  cache: RaceHoopsCellCache,
  out: Float32Array,
  resultOut: PackRaceHoopsResult,
  opts: PackRaceHoopsOptions = {},
): number {
  resultOut.count = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  const maxOut = Math.min(
    RACE_HOOPS_MAX_COUNT,
    Math.floor(out.length / RACE_HOOPS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || raceHoopsSkipReason(ring, true, view.h) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  const radiusM = ring.radiusM;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return 0;
  }

  const capped = isCappedCylinder(ring);
  const nominalCell = capped
    ? Math.min(RACE_HOOPS_CELL_M, Math.max(420, radiusM * 0.18))
    : RACE_HOOPS_CELL_M;
  const cellsAround = Math.max(6, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);

  const defaultMinDist = 30;
  const defaultMaxDist = capped ? Math.min(6_000, radiusM * 1.65) : 5_600;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 5, 12_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 100, 22_000);
  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;

  const spawnChance = clamp(opts.spawnChance ?? 0.58, 0.05, 0.96);

  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  let probes = 0;
  if (!hit) {
    const seed = seedLow32(ring);
    const halfW = widthM * 0.5;
    const uLimit = capped ? halfW * 0.84 : halfW * 0.92;
    const radiusCellsS = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
    const radiusCellsU = Math.ceil(maxDistM / cellU) + 1;
    const maxRing = Math.max(radiusCellsS, radiusCellsU);
    const isBanded = windowBandPairCount(ring) > 0;
    let count = 0;

    for (let ringIdx = 0; ringIdx <= maxRing && count < maxOut; ringIdx++) {
      for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
        if (Math.abs(dsCell) > radiusCellsS) continue;
        for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
          if (Math.abs(duCell) > radiusCellsU) continue;
          if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
            continue;
          }

          const cS = floorMod(camCellS + dsCell, cellsAround);
          const cU = camCellU + duCell;
          const h0 = hashU32(seed ^ 0x6a09e667, cS, cU);
          if (hashUnit(h0) > spawnChance) continue;

          const h1 = hashU32(seed ^ 0xbb67ae85, cS * 23 + 9, cU * 31 + 5);
          const h2 = hashU32(seed ^ 0x3c6ef372, cS * 17 + 7, cU * 41 + 13);

          const jitterS = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 101))) * cellS;
          const jitterU = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 211))) * cellU;
          const worldAbsS = floorMod(cS * cellS + jitterS, circM);
          const worldU = cU * cellU + jitterU;

          if (Math.abs(worldU) > uLimit) continue;

          const hoopRadiusM = capped
            ? 14 + hashUnit(mixHashU32(h1, 307)) * 12
            : 18 + hashUnit(mixHashU32(h1, 307)) * 18;
          if (isRaceHoopInOneillWindow(ring, worldAbsS, hoopRadiusM)) continue;

          const groundH = sampler(ring, worldAbsS, worldU);
          probes++;
          if (!Number.isFinite(groundH)) continue;

          const clearanceM = capped
            ? radiusM * (0.06 + hashUnit(mixHashU32(h1, 409)) * 0.18)
            : 55 + hashUnit(mixHashU32(h1, 409)) * 185;
          const centerH = Math.max(25, groundH + clearanceM);

          const headingU = hashUnit(mixHashU32(h2, 503));
          const headingRad = isBanded
            ? (headingU > 0.5 ? Math.PI * 0.5 : -Math.PI * 0.5) +
              (hashUnit(mixHashU32(h2, 607)) - 0.5) * 0.25
            : headingU * Math.PI * 2;

          const slot = cache.slots[count];
          if (!slot) break;
          slot.worldAbsS = worldAbsS;
          slot.worldU = worldU;
          slot.centerH = centerH;
          slot.hoopRadiusM = hoopRadiusM;
          slot.headingRad = headingRad;
          slot.phase01 = hashUnit(mixHashU32(h2, 709));
          slot.pulseFreq = 0.8 + hashUnit(mixHashU32(h1, 811)) * 1.4;
          slot.gateMix = hashUnit(mixHashU32(h0, 919));
          count++;
        }
      }
    }

    cache.ring = ring;
    cache.sampler = sampler;
    cache.camCellS = camCellS;
    cache.camCellU = camCellU;
    cache.spawnChance = spawnChance;
    cache.count = count;
  }

  let outCount = 0;
  for (let i = 0; i < cache.count && outCount < maxOut; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    const ds = wrapDeltaS(slot.worldAbsS, camAbsS, circM);
    const du = slot.worldU - camU;
    const distSq = ds * ds + du * du;
    if (distSq < minDistSq || distSq > maxDistSq) continue;

    const base = outCount * RACE_HOOPS_INSTANCE_FLOATS;
    // posAndSize: (ds, du, centerH, hoopRadiusM)
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = slot.centerH;
    out[base + 3] = slot.hoopRadiusM;
    // orientAndPhase: (headingRad, phase01, pulseFreq, gateMix)
    out[base + 4] = slot.headingRad;
    out[base + 5] = slot.phase01;
    out[base + 6] = slot.pulseFreq;
    out[base + 7] = slot.gateMix;
    // extra: (cosHeading, sinHeading, 0, 0)
    out[base + 8] = Math.cos(slot.headingRad);
    out[base + 9] = Math.sin(slot.headingRad);
    out[base + 10] = 0;
    out[base + 11] = 0;
    outCount++;
  }

  resultOut.count = outCount;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return outCount;
}
