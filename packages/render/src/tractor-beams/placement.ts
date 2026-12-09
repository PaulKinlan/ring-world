// Deterministic wrap-safe landing-pad placement for No Man's Sky Starship Landing-Pad
// Holographic Tractor-Beams & Docking Guidance Rings (`?flags=tractor-beams`, order 411 =
// PASS_ORDER.clouds + 101). Supports warm-frame 0-probe terrain caching, Option B window-strip
// exclusion via `windowBandPairCount`, full 32-bit salted PRNG (`mixHashU32`), and 0 heap
// allocations per frame.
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

/** Feature flag gating starship landing-pad tractor beams & docking rings. */
export const TRACTOR_BEAMS_FLAG = 'tractor-beams';

/** Pass order: unused slot `PASS_ORDER.clouds + 101 = 411` (< `PASS_ORDER.resolve` 800). */
export const TRACTOR_BEAMS_PASS_ORDER = PASS_ORDER.clouds + 101; // 411

/** Wrap-safe pad cell spacing (metres). */
export const TRACTOR_BEAMS_CELL_M = 768;
/** Maximum visible holographic tractor-beam pads drawn in 1 instanced call. */
export const TRACTOR_BEAMS_MAX_COUNT = 24;
/** Vertices per beam instance: 6 beam curtain facets (36) + 3 guidance oct-rings (3*8*6=144) = 180 verts. */
export const TRACTOR_BEAMS_CURTAIN_FACETS = 6;
export const TRACTOR_BEAMS_RINGS_PER_BEAM = 3;
export const TRACTOR_BEAMS_RING_SIDES = 8;
export const TRACTOR_BEAMS_VERTS_PER_INSTANCE =
  TRACTOR_BEAMS_CURTAIN_FACETS * 6 + TRACTOR_BEAMS_RINGS_PER_BEAM * TRACTOR_BEAMS_RING_SIDES * 6; // 180
/** 3 x vec4<f32> = 48 bytes per packed beam instance. */
export const TRACTOR_BEAMS_INSTANCE_FLOATS = 12;
export const TRACTOR_BEAMS_INSTANCE_BYTES = TRACTOR_BEAMS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes uniform block. */
export const TRACTOR_BEAMS_UNIFORM_FLOATS = 16;
export const TRACTOR_BEAMS_UNIFORM_BYTES = TRACTOR_BEAMS_UNIFORM_FLOATS * 4;
/** Minimum dry-ground elevation (metres) for landing-pad tractor beam stations. */
export const TRACTOR_BEAMS_MIN_GROUND_H_M = 1.0;
/** Camera depth below datum treated as subterranean (0-draw skip). */
export const TRACTOR_BEAMS_UNDERGROUND_H_M = -12;
/** WCAG-calm translucent peak alpha cap. */
export const TRACTOR_BEAMS_MAX_ALPHA = 0.52;

export type TractorBeamsGroundSampler = (ring: RingSpec, absSCoord: number, uM: number) => number;

export function defaultTractorBeamsGroundSampler(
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

export type TractorBeamsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'wrecked'
  | 'underground'
  | 'no-beams'
  | 'zero-viewport';

export interface TractorBeamsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: TractorBeamsSkipReason;
  usedF16: boolean;
  cacheHit: boolean;
  probesThisFrame: number;
}

interface CachedBeamSlot {
  worldAbsS: number;
  worldU: number;
  groundH: number;
  beamHeightM: number;
  padRadiusM: number;
  phase01: number;
  pulseFreq: number;
  modeMix: number;
  yawRad: number;
}

/** Zero-allocation warm cache eliminating terrain probes when camera stays in cell. */
export class TractorBeamsCellCache {
  ring: RingSpec | null = null;
  sampler: TractorBeamsGroundSampler | null = null;
  camCellS = Number.NaN;
  camCellU = Number.NaN;
  spawnChance = -1;
  count = 0;
  readonly slots: CachedBeamSlot[];

  constructor() {
    this.slots = Array.from({ length: TRACTOR_BEAMS_MAX_COUNT }, () => ({
      worldAbsS: 0,
      worldU: 0,
      groundH: 0,
      beamHeightM: 0,
      padRadiusM: 0,
      phase01: 0,
      pulseFreq: 0,
      modeMix: 0,
      yawRad: 0,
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
  return 0x3b8bc1a5;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Excludes O'Neill Option B glass window strips (`windowBandPairCount(ring) >= 1`) with a
 * pair-scaled angular clearance margin around the pad radius.
 */
export function isTractorBeamInOneillWindow(
  ring: RingSpec,
  absSCoord: number,
  radiusM = 28,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015 / Math.max(1, pairs * 0.35) + Math.max(0, radiusM * 1.3) / circM;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - margin)) return true;
  if (isOneillWindowStrip(ring, sNorm + margin)) return true;
  return false;
}

export function tractorBeamsSkipReason(
  ring: RingSpec | null | undefined,
  active = true,
  viewH = 0,
): TractorBeamsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (Number.isFinite(viewH) && viewH < TRACTOR_BEAMS_UNDERGROUND_H_M) return 'underground';
  return 'ok';
}

export interface PackTractorBeamsOptions {
  readonly minDistM?: number;
  readonly maxDistM?: number;
  readonly spawnChance?: number;
}

export interface PackTractorBeamsResult {
  count: number;
  cacheHit: boolean;
  probes: number;
}

/**
 * Deterministically packs up to `TRACTOR_BEAMS_MAX_COUNT` holographic tractor-beam pads into `out`
 * (`0` allocations per call; `0` terrain probes on warm cell cache hit).
 */
export function packTractorBeamsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: TractorBeamsGroundSampler,
  cache: TractorBeamsCellCache,
  out: Float32Array,
  resultOut: PackTractorBeamsResult,
  opts: PackTractorBeamsOptions = {},
): number {
  resultOut.count = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  const maxOut = Math.min(
    TRACTOR_BEAMS_MAX_COUNT,
    Math.floor(out.length / TRACTOR_BEAMS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || tractorBeamsSkipReason(ring, true, view.h) !== 'ok') return 0;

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
    ? Math.min(TRACTOR_BEAMS_CELL_M, Math.max(360, radiusM * 0.16))
    : TRACTOR_BEAMS_CELL_M;
  const cellsAround = Math.max(6, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);

  const defaultMinDist = 35;
  const defaultMaxDist = capped ? Math.min(5_200, radiusM * 1.45) : 4_800;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 5, 10_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 100, 20_000);
  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;

  const spawnChance = clamp(opts.spawnChance ?? 0.56, 0.05, 0.96);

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
          const h0 = hashU32(seed ^ 0x243f6a88, cS, cU);
          if (hashUnit(h0) > spawnChance) continue;

          const h1 = hashU32(seed ^ 0x85a308d3, cS * 19 + 5, cU * 37 + 13);
          const h2 = hashU32(seed ^ 0x13198a2e, cS * 29 + 7, cU * 17 + 11);

          const jitterS = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 101))) * cellS;
          const jitterU = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 211))) * cellU;
          const worldAbsS = floorMod(cS * cellS + jitterS, circM);
          const worldU = cU * cellU + jitterU;

          if (Math.abs(worldU) > uLimit) continue;

          const padRadiusM = 14 + hashUnit(mixHashU32(h1, 307)) * 16; // 14..30 m pad
          if (isTractorBeamInOneillWindow(ring, worldAbsS, padRadiusM)) continue;

          const groundH = sampler(ring, worldAbsS, worldU);
          probes++;
          if (!Number.isFinite(groundH) || groundH < TRACTOR_BEAMS_MIN_GROUND_H_M) continue;

          const slot = cache.slots[count];
          if (!slot) break;
          slot.worldAbsS = worldAbsS;
          slot.worldU = worldU;
          slot.groundH = groundH;
          slot.padRadiusM = padRadiusM;
          slot.beamHeightM = 120 + hashUnit(mixHashU32(h1, 409)) * 160; // 120..280 m beam column
          slot.phase01 = hashUnit(mixHashU32(h2, 503));
          slot.pulseFreq = 0.65 + hashUnit(mixHashU32(h2, 607)) * 0.85;
          slot.modeMix = hashUnit(mixHashU32(h1, 709));
          slot.yawRad = hashUnit(mixHashU32(h0, 811)) * Math.PI * 2;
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

    const base = outCount * TRACTOR_BEAMS_INSTANCE_FLOATS;
    // posAndHeight: (ds, du, groundH, beamHeightM)
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = slot.groundH;
    out[base + 3] = slot.beamHeightM;
    // shapeAndPhase: (padRadiusM, phase01, pulseFreq, modeMix)
    out[base + 4] = slot.padRadiusM;
    out[base + 5] = slot.phase01;
    out[base + 6] = slot.pulseFreq;
    out[base + 7] = slot.modeMix;
    // extra: (yawRad, 0, 0, 0)
    out[base + 8] = slot.yawRad;
    out[base + 9] = 0;
    out[base + 10] = 0;
    out[base + 11] = 0;
    outCount++;
  }

  resultOut.count = outCount;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return outCount;
}
