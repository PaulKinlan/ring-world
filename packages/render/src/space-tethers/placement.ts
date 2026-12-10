// Deterministic wrap-safe placement, dry highland anchor selection, Option B O'Neill
// window-strip exclusion, and uniform/instance packing for Orbital Space-Elevator Tethers
// & Climbing Cargo Light-Pods (`?flags=space-tethers`, order 352). Zero GPU API dependencies;
// zero per-frame heap allocations.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/** Feature flag gating this pass (`?flags=space-tethers`). */
export const SPACE_TETHERS_FLAG = 'space-tethers';

/** Runs after clouds (310) / meteor-shower (350), strictly before resolve (800). */
export const SPACE_TETHERS_PASS_ORDER = PASS_ORDER.clouds + 42; // 352

export const SPACE_TETHER_CELL_M = 2_400;
export const SPACE_TETHER_DEFAULT_DRAW_DIST_M = 16_000;
export const SPACE_TETHER_FADE_START_M = 12_800;
export const MAX_SPACE_TETHERS = 24;
const MAX_CACHED_ANCHORS = 128;

/** Minimum dry-land elevation (metres) for a highland orbital elevator anchor station. */
export const SPACE_TETHER_MIN_LAND_H_M = 2.0;
/** Minimum cardinal-footprint elevation (metres, ±24 m) so anchor stations stay firmly dry. */
export const SPACE_TETHER_CARDINAL_MIN_H_M = 1.0;
export const SPACE_TETHER_FOOTPRINT_M = 24;
/** Option B O'Neill window-strip safety margin (metres) on both sides of land/glass seams. */
export const SPACE_TETHER_WINDOW_MARGIN_M = 60;

/** Underground fast-skip thresholds (strict 0 draws). */
export const SPACE_TETHER_UNDERGROUND_H_M = -25;
export const SPACE_TETHER_UNDERGROUND_ENCLOSURE = 0.85;
export const SPACE_TETHER_UNDERGROUND_DEPTH_M = 10;

/** 3 vec4<f32> = 12 floats = 48 bytes uniform config. */
export const SPACE_TETHER_UNIFORM_FLOATS = 12;
export const SPACE_TETHER_UNIFORM_BYTES = SPACE_TETHER_UNIFORM_FLOATS * 4;

/** 3 vec4<f32> = 12 floats = 48 bytes per packed space-elevator tether instance. */
export const SPACE_TETHER_INSTANCE_FLOATS = 12;
export const SPACE_TETHER_INSTANCE_BYTES = SPACE_TETHER_INSTANCE_FLOATS * 4;
export const SPACE_TETHER_MAX_HDR = 2.2;

export type SpaceTetherGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type SpaceTethersSkipReason = 'none' | 'disabled' | 'wrecked' | 'underground' | 'empty';

export interface SpaceTethersPackScratch {
  readonly instances: Float32Array;
  readonly dist2: Float64Array;
  readonly cacheWorldS: Float64Array;
  readonly cacheWorldU: Float64Array;
  readonly cacheBaseH: Float32Array;
  readonly cacheSpanH: Float32Array;
  readonly cacheHalfW: Float32Array;
  readonly cachePhase: Float32Array;
  readonly cacheSpeed: Float32Array;
  readonly cacheAxisHub: Uint8Array;
  readonly cacheTint: Float32Array;
  cacheRing: RingSpec | null;
  cacheSampler: SpaceTetherGroundSampler | null;
  cacheCenterCellS: number;
  cacheCenterCellU: number;
  cacheDrawDistM: number;
  cacheCount: number;
}

export interface SpaceTethersOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly drawDistM?: number;
  readonly intensity?: number;
  readonly groundSampler?: SpaceTetherGroundSampler | null;
}

export interface SpaceTethersDebugOverride {
  readonly timeS?: number;
  readonly sunVisible?: number;
  readonly intensity?: number;
  readonly underground?: boolean;
}

export interface SpaceTethersPassStats {
  readonly enabled: boolean;
  readonly useF16: boolean;
  readonly lastVisibleCount: number;
  readonly lastDrawCalls: number;
  readonly lastCoalesced: boolean;
  readonly lastSkippedReason: SpaceTethersSkipReason;
}

export function createSpaceTethersPackScratch(
  maxVisible: number = MAX_SPACE_TETHERS,
): SpaceTethersPackScratch {
  const cap = Math.max(1, Math.min(Math.floor(maxVisible), MAX_SPACE_TETHERS));
  return {
    instances: new Float32Array(cap * SPACE_TETHER_INSTANCE_FLOATS),
    dist2: new Float64Array(cap),
    cacheWorldS: new Float64Array(MAX_CACHED_ANCHORS),
    cacheWorldU: new Float64Array(MAX_CACHED_ANCHORS),
    cacheBaseH: new Float32Array(MAX_CACHED_ANCHORS),
    cacheSpanH: new Float32Array(MAX_CACHED_ANCHORS),
    cacheHalfW: new Float32Array(MAX_CACHED_ANCHORS),
    cachePhase: new Float32Array(MAX_CACHED_ANCHORS),
    cacheSpeed: new Float32Array(MAX_CACHED_ANCHORS),
    cacheAxisHub: new Uint8Array(MAX_CACHED_ANCHORS),
    cacheTint: new Float32Array(MAX_CACHED_ANCHORS * 3),
    cacheRing: null,
    cacheSampler: null,
    cacheCenterCellS: Number.NaN,
    cacheCenterCellU: Number.NaN,
    cacheDrawDistM: Number.NaN,
    cacheCount: 0,
  };
}

function cleanFinite(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const c = Math.min(Math.max(value, lo), hi);
  return c === 0 ? 0 : c;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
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

export function tetherRingSeedU32(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = typeof seed === 'number' && Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

export function hashTetherCell(
  seedU32: number,
  cellS: number,
  cellU: number,
  salt: number,
): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

// Luminous orbital carbon-nanotube tether tint palettes (cool cerulean, orbital teal, champagne-gold).
const TETHER_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.52, 0.86, 1.0],
  [0.44, 0.94, 0.92],
  [0.68, 0.84, 1.0],
  [0.92, 0.82, 0.58],
];

/**
 * Pure fast-skip gate: returns why `SpaceTethersPass` must skip with strict `0` draw calls
 * (`disabled`, `wrecked`, or `underground`).
 */
export function spaceTethersSkipReason(
  ring: Readonly<RingSpec> | null | undefined,
  enabled: boolean,
  camH: number,
  underground: boolean,
  surfaceHeightM: number | null,
  enclosure: number,
  intensity: number,
  override?: SpaceTethersDebugOverride | null,
): Exclude<SpaceTethersSkipReason, 'empty'> {
  if (!enabled) return 'disabled';
  const effIntensity = clamp(
    override?.intensity !== undefined ? override.intensity : intensity,
    0,
    2,
  );
  if (effIntensity <= 1e-4) return 'disabled';

  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    ring.condition === 'wrecked'
  ) {
    return 'wrecked';
  }

  if (override?.underground === true) return 'underground';
  if (override?.underground !== false) {
    if (underground) return 'underground';
    if (cleanFinite(enclosure, 0) >= SPACE_TETHER_UNDERGROUND_ENCLOSURE) return 'underground';
    const safeH = cleanFinite(camH, 0);
    if (safeH < SPACE_TETHER_UNDERGROUND_H_M) return 'underground';
    if (
      surfaceHeightM !== null &&
      Number.isFinite(surfaceHeightM) &&
      surfaceHeightM - safeH >= SPACE_TETHER_UNDERGROUND_DEPTH_M
    ) {
      return 'underground';
    }
  }
  return 'none';
}

/**
 * Returns the number of alternating Land/Window band pairs on an O'Neill Option B cylinder
 * (normalizes explicit even/odd `bands >= 2` and omitted `bands` on `generator: 'oneill-banded-v1'`
 * to `3` pairs; returns `0` for Option A `bands: 1` and open rings).
 */
export function spaceTethersOneillBandPairCount(
  ring: Readonly<RingSpec> | null | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/** True when circumferential fraction `sNorm` falls on an O'Neill Option B glass bay or seam margin. */
export function isSpaceTetherSNormInOneillWindow(
  ring: Readonly<RingSpec> | null | undefined,
  sNorm: number,
): boolean {
  if (!Number.isFinite(sNorm)) return false;
  const pairs = spaceTethersOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/**
 * Returns `true` when world circumferential coordinate `worldS` falls inside (or within
 * `marginM` of) an O'Neill Option B glass window strip (`ends === 'caps'` with Option B bands).
 */
export function isExcludedSpaceTetherWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  marginM = SPACE_TETHER_WINDOW_MARGIN_M,
): boolean {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(worldS)) return true;
  if (spaceTethersOneillBandPairCount(ring) <= 0) return false;
  const sNorm = floorMod(worldS, C) / C;
  if (isSpaceTetherSNormInOneillWindow(ring, sNorm)) return true;
  if (marginM > 0) {
    const dHalf = (marginM * 0.5) / C;
    const dFull = marginM / C;
    if (
      isSpaceTetherSNormInOneillWindow(ring, sNorm + dHalf) ||
      isSpaceTetherSNormInOneillWindow(ring, sNorm - dHalf) ||
      isSpaceTetherSNormInOneillWindow(ring, sNorm + dFull) ||
      isSpaceTetherSNormInOneillWindow(ring, sNorm - dFull)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Multi-tile wrap-safe `RingPos` helper (`ts0 * TILE_BASE_M + s`) checking whether an orbital
 * space-elevator anchor falls on an O'Neill Option B glass window strip or seam margin.
 */
export function isSpaceTetherPosInOneillWindow(
  ring: Readonly<RingSpec> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  marginM = SPACE_TETHER_WINDOW_MARGIN_M,
): boolean {
  if (!ring || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  return isExcludedSpaceTetherWindow(ring, pos.ts0 * TILE_BASE_M + pos.s, marginM);
}

function sampleDryGround(
  sampler: SpaceTetherGroundSampler,
  ring: RingSpec,
  worldS: number,
  uM: number,
): number {
  const C = ring.circumferenceM;
  const wS = floorMod(worldS, C);
  const ts0 = Math.floor(wS / TILE_BASE_M);
  const sOff = wS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, sOff, uM);
}

/**
 * Deterministically packs up to `MAX_SPACE_TETHERS` nearest dry highland orbital space-elevator
 * tethers within `drawDistM` of `viewPos` into `scratch.instances` without heap allocation.
 * Strictly honors `h > 2.0` dry-land sampling (`syntheticHeightRaw` default), cardinal dry-land
 * footprint verification, wrap-safe `floorMod` / `deltaAlong`, compact-ring dedup, and Option B
 * O'Neill window-strip exclusion.
 */
export function packSpaceTethersInto(
  scratch: SpaceTethersPackScratch,
  ring: RingSpec,
  viewPos: Readonly<RingPos>,
  drawDistM: number = SPACE_TETHER_DEFAULT_DRAW_DIST_M,
  groundSampler: SpaceTetherGroundSampler = syntheticHeightRaw,
): number {
  if (!ring || !viewPos || !scratch?.instances || !scratch?.dist2) return 0;
  const C = ring.circumferenceM;
  const R = ring.radiusM;
  if (!Number.isFinite(C) || C <= 100 || !Number.isFinite(R) || R <= 100) return 0;
  if (
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return 0;
  }

  const safeDrawDist = clamp(drawDistM, 800, 48_000);
  const maxDist2 = safeDrawDist * safeDrawDist;
  const fadeStartM = Math.min(SPACE_TETHER_FADE_START_M, safeDrawDist * 0.78);
  const camAbsS = floorMod(absS(viewPos), C);
  if (!Number.isFinite(camAbsS)) return 0;

  const cap = Math.min(
    Math.floor(scratch.instances.length / SPACE_TETHER_INSTANCE_FLOATS),
    scratch.dist2.length,
    MAX_SPACE_TETHERS,
  );
  if (cap <= 0) return 0;

  const cellCountS = Math.max(1, Math.round(C / SPACE_TETHER_CELL_M));
  const cellSizeS = C / cellCountS;
  const cellSizeU = SPACE_TETHER_CELL_M;
  const centerCellS = Math.floor(camAbsS / cellSizeS);
  const centerCellU = Math.floor(viewPos.u / cellSizeU);

  const conditionGain =
    ring.condition === 'pristine'
      ? 1.0
      : ring.condition === 'weathered'
        ? 0.92
        : ring.condition === 'failing'
          ? 0.76
          : 0.0;
  if (conditionGain <= 0) return 0;

  // Rebuild zero-alloc cell-anchor cache only when ring, sampler, draw distance, or 2.4 km cell changes.
  if (
    scratch.cacheRing !== ring ||
    scratch.cacheSampler !== groundSampler ||
    scratch.cacheCenterCellS !== centerCellS ||
    scratch.cacheCenterCellU !== centerCellU ||
    scratch.cacheDrawDistM !== safeDrawDist
  ) {
    const rawRadS = Math.min(10, Math.ceil(safeDrawDist / Math.max(cellSizeS, 100)) + 1);
    const maxHalfNeg = Math.floor((cellCountS - 1) / 2);
    const maxHalfPos = Math.floor(cellCountS / 2);
    const minDcs = -Math.min(rawRadS, maxHalfNeg);
    const maxDcs = Math.min(rawRadS, maxHalfPos);
    const radU = Math.min(10, Math.ceil(safeDrawDist / cellSizeU) + 1);
    const cellCullR = safeDrawDist + Math.max(cellSizeS, cellSizeU) * 1.5;
    const cellCullR2 = cellCullR * cellCullR;

    const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 180) : 25_000;
    const capped = isCappedCylinder(ring);
    const seedU32 = tetherRingSeedU32(ring.seed);
    let cached = 0;

    for (let dcs = minDcs; dcs <= maxDcs && cached < MAX_CACHED_ANCHORS; dcs++) {
      const wrappedCellS = floorMod(centerCellS + dcs, cellCountS);
      const minCellDs = Math.max(0, Math.abs(dcs) - 1) * cellSizeS;
      const minCellDs2 = minCellDs * minCellDs;
      for (let dcu = -radU; dcu <= radU && cached < MAX_CACHED_ANCHORS; dcu++) {
        const minCellDu = Math.max(0, Math.abs(dcu) - 1) * cellSizeU;
        if (minCellDs2 + minCellDu * minCellDu > cellCullR2) continue;

        const cellU = centerCellU + dcu;
        const prob = hashToUnit(hashTetherCell(seedU32, wrappedCellS, cellU, 1));
        if (prob >= 0.48) continue;

        // Pick the highest dry highland anchor among 2 deterministic sub-cell candidates.
        let bestS = 0;
        let bestU = 0;
        let bestH = Number.NEGATIVE_INFINITY;
        let bestSalt = 0;

        for (let k = 0; k < 2; k++) {
          const jS =
            0.14 + 0.72 * hashToUnit(hashTetherCell(seedU32, wrappedCellS, cellU, 10 + k * 2));
          const jU =
            0.14 + 0.72 * hashToUnit(hashTetherCell(seedU32, wrappedCellS, cellU, 11 + k * 2));
          const candS = floorMod((wrappedCellS + jS) * cellSizeS, C);
          const candU = (cellU + jU) * cellSizeU;
          if (halfWidth > 0 && Math.abs(candU) > halfWidth) continue;
          if (isExcludedSpaceTetherWindow(ring, candS, SPACE_TETHER_WINDOW_MARGIN_M)) continue;

          const hC = sampleDryGround(groundSampler, ring, candS, candU);
          if (!Number.isFinite(hC) || hC <= SPACE_TETHER_MIN_LAND_H_M) continue;
          if (hC <= bestH) continue;

          // Verify 4 cardinal anchor footprint points are also strictly dry land (> 1.0 m).
          const fp = SPACE_TETHER_FOOTPRINT_M;
          const hN = sampleDryGround(groundSampler, ring, candS + fp, candU);
          if (!Number.isFinite(hN) || hN <= SPACE_TETHER_CARDINAL_MIN_H_M) continue;
          const hS = sampleDryGround(groundSampler, ring, candS - fp, candU);
          if (!Number.isFinite(hS) || hS <= SPACE_TETHER_CARDINAL_MIN_H_M) continue;
          const hE = sampleDryGround(groundSampler, ring, candS, candU + fp);
          if (!Number.isFinite(hE) || hE <= SPACE_TETHER_CARDINAL_MIN_H_M) continue;
          const hW = sampleDryGround(groundSampler, ring, candS, candU - fp);
          if (!Number.isFinite(hW) || hW <= SPACE_TETHER_CARDINAL_MIN_H_M) continue;

          bestS = candS;
          bestU = candU;
          bestH = hC;
          bestSalt = k;
        }

        if (!Number.isFinite(bestH)) continue;

        const hSpan = hashToUnit(hashTetherCell(seedU32, wrappedCellS, cellU, 30 + bestSalt));
        const hPhase = hashToUnit(hashTetherCell(seedU32, wrappedCellS, cellU, 40 + bestSalt));
        const hStyle = hashTetherCell(seedU32, wrappedCellS, cellU, 50 + bestSalt);

        let spanH: number;
        let isAxisHub = 0;
        if (capped) {
          // O'Neill cylinder: link dry land strip cleanly straight up to the zero-G central axis hub.
          const topHubH = Math.min(R * 0.96, 8_000);
          spanH = clamp(topHubH - bestH, 120, 8_000);
          isAxisHub = 1;
        } else {
          // Open Ringworld: tower dramatically skyward toward the overhead arch.
          spanH = clamp(Math.min(R * 0.14, 4_800 + hSpan * 3_200), 1_400, 8_000);
        }

        const palette = TETHER_PALETTES[hStyle % TETHER_PALETTES.length] ?? TETHER_PALETTES[0];
        scratch.cacheWorldS[cached] = bestS;
        scratch.cacheWorldU[cached] = bestU;
        scratch.cacheBaseH[cached] = bestH;
        scratch.cacheSpanH[cached] = spanH;
        scratch.cacheHalfW[cached] = 2.8 + hashToUnit(hStyle) * 1.8;
        scratch.cachePhase[cached] = hPhase;
        scratch.cacheSpeed[cached] = 0.78 + hashToUnit(hashU32(hStyle ^ 0x517cc1b7)) * 0.44;
        scratch.cacheAxisHub[cached] = isAxisHub;
        const tBase = cached * 3;
        scratch.cacheTint[tBase] = palette?.[0] ?? 0.52;
        scratch.cacheTint[tBase + 1] = palette?.[1] ?? 0.86;
        scratch.cacheTint[tBase + 2] = palette?.[2] ?? 1.0;
        cached++;
      }
    }

    scratch.cacheRing = ring;
    scratch.cacheSampler = groundSampler;
    scratch.cacheCenterCellS = centerCellS;
    scratch.cacheCenterCellU = centerCellU;
    scratch.cacheDrawDistM = safeDrawDist;
    scratch.cacheCount = cached;
  }

  const out = scratch.instances;
  const distScratch = scratch.dist2;
  const cachedCount = scratch.cacheCount;
  let count = 0;

  for (let i = 0; i < cachedCount; i++) {
    const worldS = scratch.cacheWorldS[i] ?? 0;
    const worldU = scratch.cacheWorldU[i] ?? 0;
    const anchorTs0 = Math.floor(worldS / TILE_BASE_M);
    const anchorSOff = worldS - anchorTs0 * TILE_BASE_M;
    const ds = deltaAlong(viewPos.ts0, viewPos.s, anchorTs0, anchorSOff, C);
    const du = worldU - viewPos.u;
    const dist2 = ds * ds + du * du;
    if (!Number.isFinite(dist2) || dist2 < 900 || dist2 > maxDist2) continue;

    const distM = Math.sqrt(dist2);
    const fadeAlpha =
      (1 - smoothstep(fadeStartM, safeDrawDist, distM)) *
      smoothstep(30, 140, distM) *
      conditionGain;
    if (fadeAlpha <= 1e-4) continue;

    let insertAt = count;
    if (count < cap) {
      count++;
    } else if (dist2 >= (distScratch[cap - 1] ?? Number.POSITIVE_INFINITY)) {
      continue;
    } else {
      insertAt = cap - 1;
    }

    while (insertAt > 0 && dist2 < (distScratch[insertAt - 1] ?? 0)) {
      distScratch[insertAt] = distScratch[insertAt - 1] ?? 0;
      const dstBase = insertAt * SPACE_TETHER_INSTANCE_FLOATS;
      const srcBase = (insertAt - 1) * SPACE_TETHER_INSTANCE_FLOATS;
      for (let f = 0; f < SPACE_TETHER_INSTANCE_FLOATS; f++) {
        out[dstBase + f] = out[srcBase + f] ?? 0;
      }
      insertAt--;
    }

    const base = insertAt * SPACE_TETHER_INSTANCE_FLOATS;
    const tBase = i * 3;
    distScratch[insertAt] = dist2;
    // anchor0: ds, du, baseH, spanH
    out[base] = cleanFinite(ds, 0);
    out[base + 1] = cleanFinite(du, 0);
    out[base + 2] = cleanFinite(scratch.cacheBaseH[i], 0);
    out[base + 3] = cleanFinite(scratch.cacheSpanH[i], 1_500);
    // style0: halfWidthM, phase01, speedScale, isAxisHub
    out[base + 4] = scratch.cacheHalfW[i] ?? 3.5;
    out[base + 5] = scratch.cachePhase[i] ?? 0;
    out[base + 6] = scratch.cacheSpeed[i] ?? 1;
    out[base + 7] = scratch.cacheAxisHub[i] ?? 0;
    // color0: tintR, tintG, tintB, fadeAlpha
    out[base + 8] = scratch.cacheTint[tBase] ?? 0.52;
    out[base + 9] = scratch.cacheTint[tBase + 1] ?? 0.86;
    out[base + 10] = scratch.cacheTint[tBase + 2] ?? 1.0;
    out[base + 11] = cleanFinite(fadeAlpha, 0);
  }

  return count;
}

/** Packs per-frame uniforms (12 floats / 48 B) with strict finite sanitization. */
export function packSpaceTetherUniforms(
  out: Float32Array,
  animTimeS: number,
  reducedMotion: boolean,
  sunVisible: number,
  intensity: number,
  fovRad: number,
  widthPx: number,
  heightPx: number,
  starColorRGB: readonly [number, number, number] | undefined,
): void {
  if (out.length < SPACE_TETHER_UNIFORM_FLOATS) return;
  const safeTime = reducedMotion ? 0 : cleanFinite(animTimeS, 0);
  // Wrap animation clock modulo 3600 s in float64 to preserve float32 shader precision indefinitely.
  const wrappedTime = floorMod(safeTime, 3600);
  const safeSun = clamp(cleanFinite(sunVisible, 0.5), 0, 1);
  // Luminous in both daylight & dramatic twilight/night (stronger beacon/pod glow at night).
  const visibilityGain = 0.72 + 0.55 * (1 - safeSun);
  const safeIntensity = clamp(cleanFinite(intensity, 1), 0, 2);

  const safeW = Math.max(1, cleanFinite(widthPx, 1280));
  const safeH = Math.max(1, cleanFinite(heightPx, 720));
  const safeFov = clamp(cleanFinite(fovRad, Math.PI / 3), 0.2, 2.6);
  const pixAngApprox = clamp(safeFov / Math.max(safeH, safeW * 0.5), 1e-5, 0.05);

  const cR = cleanFinite(starColorRGB?.[0], 1);
  const cG = cleanFinite(starColorRGB?.[1], 0.95);
  const cB = cleanFinite(starColorRGB?.[2], 0.9);
  const mag = Math.hypot(cR, cG, cB);
  const validCol = Number.isFinite(mag) && mag > 1e-3 && mag < 1e12;

  // config0: animTimeS, motionScale, visibilityGain, intensity
  out[0] = cleanFinite(wrappedTime, 0);
  out[1] = reducedMotion ? 0 : 1;
  out[2] = visibilityGain;
  out[3] = safeIntensity;

  // config1: pixAngApprox, podBrightness, maxHdr, reserved
  out[4] = pixAngApprox;
  out[5] = 1.15 + 0.45 * (1 - safeSun);
  out[6] = SPACE_TETHER_MAX_HDR;
  out[7] = 0;

  // starTint: starR, starG, starB, sunVis
  out[8] = validCol ? clamp(cR, 0, 4) : 1.0;
  out[9] = validCol ? clamp(cG, 0, 4) : 0.95;
  out[10] = validCol ? clamp(cB, 0, 4) : 0.9;
  out[11] = safeSun;
}
