// Coordinate wrapping, O'Neill Option B window-strip exclusion, and synchronized 3D cutout
// collection shared by `DiggingPass` and `TerrainPass` (`#5785`).
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import type { DigChunkSlot } from './types.ts';

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/**
 * Reusable 3D cutout snapshot populated by `DiggingPass.collectActiveCutouts` for `TerrainPass`
 * so terrain cutouts remain synchronized with chunks actually meshed, uploaded, and drawn this frame.
 */
export interface DiggingActiveCutout {
  ts0: number;
  s: number;
  u: number;
  h: number;
  spanM: number;
  hasBounds: boolean;
  minS: number;
  maxS: number;
  minU: number;
  maxU: number;
  minH: number;
  maxH: number;
}

export interface DiggingChunkOriginMeta {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly spanM: number;
}

export interface DiggingDrawnChunkLike {
  readonly slot: DigChunkSlot;
  readonly meta: DiggingChunkOriginMeta;
}

/**
 * Overflow-safe absolute along-ring arc coordinate wrapped into `[0, circ)`.
 * Avoids `ts0 * TILE_BASE_M` overflow to `Infinity` at extreme tile indices (`ts0 = 5 * 2 ** 1018`).
 */
export function wrapDiggingAbsS(pos: RingPos, circ: number): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? wrapped : Number.NaN;
  }
  const direct = absS(pos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? wrapped : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? wrapped : Number.NaN;
}

/**
 * Overflow-safe shortest signed along-ring delta `to - from` in `[-circ / 2, circ / 2]`.
 * Falls back to modular wrapped difference when `deltaPosS` overflows at extreme tile indices.
 */
export function safeDiggingDeltaS(from: RingPos, to: RingPos, circ: number): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from, to, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapDiggingAbsS(from, circ);
  const b = wrapDiggingAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d;
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, `bands: 3`, or defaulted
 * `oneill-banded-v1` with omitted `bands`; `0` for Open Rings and solid Option A cylinders).
 */
export function diggingOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const direct = windowBandPairCount(ring);
  if (direct > 0) return direct;
  const normalizedGen =
    typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (ring.bands === undefined && normalizedGen === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Overflow-safe `wrapDiggingAbsS(pos, C)` + `floorMod` check returning true when an excavation
 * chunk position falls inside an O'Neill Option B transparent glass window strip (plus 1.5% seam margin).
 */
export function isDiggingPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  const pairs = diggingOneillBandPairCount(ring);
  if (pairs <= 0 || !ring || !pos) return false;
  const C = ring.circumferenceM;
  if (!(C > 0) || !Number.isFinite(C)) return false;
  const sWrapped = wrapDiggingAbsS(pos, C);
  if (!Number.isFinite(sWrapped)) return false;
  const sNorm = sWrapped / C;
  const p = floorMod(sNorm * pairs, 1);
  return (
    p >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    p < ONEILL_WINDOW_SEAM_MARGIN ||
    p > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/**
 * Populates `out` (reusing existing entries for zero steady-state allocation) with every 3D
 * chunk box that `DiggingPass` has meshed, uploaded, and kept visible for `ring` this frame
 * (plus any all-air excavated chunks sitting above a drawn floor chunk in the same column).
 */
export function collectDiggingActiveCutouts(
  ring: RingSpec,
  draws: readonly DiggingDrawnChunkLike[],
  drawnCount: number,
  allAirChunks: ReadonlyMap<string, DiggingChunkOriginMeta>,
  originScratch: RingPos,
  out: DiggingActiveCutout[],
): number {
  if (drawnCount <= 0) return 0;

  let count = 0;
  for (let i = 0; i < drawnCount; i++) {
    const d = draws[i];
    if (!d) continue;
    const meta = d.meta;
    const b = d.slot.bounds;
    const hasBounds =
      Number.isFinite(b.minS) &&
      Number.isFinite(b.maxS) &&
      Number.isFinite(b.minU) &&
      Number.isFinite(b.maxU) &&
      Number.isFinite(b.minH) &&
      Number.isFinite(b.maxH) &&
      b.maxS > b.minS &&
      b.maxU > b.minU;
    let dst = out[count];
    if (!dst) {
      dst = {
        ts0: meta.ts0,
        s: meta.s,
        u: meta.u,
        h: meta.h,
        spanM: meta.spanM,
        hasBounds,
        minS: hasBounds ? b.minS : 0,
        maxS: hasBounds ? b.maxS : 0,
        minU: hasBounds ? b.minU : 0,
        maxU: hasBounds ? b.maxU : 0,
        minH: hasBounds ? b.minH : 0,
        maxH: hasBounds ? b.maxH : 0,
      };
      out[count] = dst;
    } else {
      dst.ts0 = meta.ts0;
      dst.s = meta.s;
      dst.u = meta.u;
      dst.h = meta.h;
      dst.spanM = meta.spanM;
      dst.hasBounds = hasBounds;
      dst.minS = hasBounds ? b.minS : 0;
      dst.maxS = hasBounds ? b.maxS : 0;
      dst.minU = hasBounds ? b.minU : 0;
      dst.maxU = hasBounds ? b.maxU : 0;
      dst.minH = hasBounds ? b.minH : 0;
      dst.maxH = hasBounds ? b.maxH : 0;
    }
    count += 1;
  }

  if (allAirChunks.size > 0) {
    const C = ring.circumferenceM;
    const hasOptionBWindows = diggingOneillBandPairCount(ring) > 0;
    const baseDrawn = count;
    for (const air of allAirChunks.values()) {
      let hasFloorBelow = false;
      for (let j = 0; j < baseDrawn; j++) {
        const floor = out[j] as DiggingActiveCutout;
        if (
          floor.h < air.h - 1e-3 &&
          Math.abs(floor.u - air.u) <= 1e-3 &&
          Math.abs(floor.spanM - air.spanM) <= 1e-3
        ) {
          originScratch.ts0 = floor.ts0;
          originScratch.s = floor.s;
          originScratch.u = floor.u;
          originScratch.h = floor.h;
          const ds = safeDiggingDeltaS(originScratch, air, C);
          if (Math.abs(ds) <= 1e-3) {
            hasFloorBelow = true;
            break;
          }
        }
      }
      if (!hasFloorBelow) continue;
      if (hasOptionBWindows) {
        originScratch.ts0 = air.ts0;
        originScratch.s = air.s + air.spanM * 0.5;
        originScratch.u = air.u;
        originScratch.h = air.h;
        if (isDiggingPosInOneillWindow(ring, originScratch)) {
          continue;
        }
      }
      let dst = out[count];
      if (!dst) {
        dst = {
          ts0: air.ts0,
          s: air.s,
          u: air.u,
          h: air.h,
          spanM: air.spanM,
          hasBounds: false,
          minS: 0,
          maxS: 0,
          minU: 0,
          maxU: 0,
          minH: 0,
          maxH: 0,
        };
        out[count] = dst;
      } else {
        dst.ts0 = air.ts0;
        dst.s = air.s;
        dst.u = air.u;
        dst.h = air.h;
        dst.spanM = air.spanM;
        dst.hasBounds = false;
        dst.minS = 0;
        dst.maxS = 0;
        dst.minU = 0;
        dst.maxU = 0;
        dst.minH = 0;
        dst.maxH = 0;
      }
      count += 1;
    }
  }

  return count;
}
