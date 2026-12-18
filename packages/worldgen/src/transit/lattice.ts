// Deterministic ring-wide transit lattice, scale-invariant layout, dry/vault probing,
// and bounded spatial queries (`stationsNear`, `stationById`).
// Pure arithmetic, @arcward/detmath, and @arcward/rng only (no banned Math.* calls).
import { type Condition, deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { worldgenRootSeed } from '../context/seed-lineage.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { needsWorldGeneratorLoad } from '../generators/lazy.ts';
import { heightAt } from '../terrain/layers.ts';
import { FOUNDATION_SHELL_MARGIN_M, foundationHeightAt } from '../volume/foundation.ts';
import {
  isTransitPosInOneillOptionBWindow,
  maxTransitOptionBSnapM,
  resolveTransitOptionBBandPairs,
  snapTransitAbsSToOneillLandStrip,
} from './option-b.ts';
import type { TransitSegmentState, TransitStation, TransitStationKind } from './types.ts';

const SCALE_HEIGHT_1G_M = 8500;
const RIM_MIN_SCALE_HEIGHTS = 12;
const SMALL_RING_MAX_CIRC_M = 5e7;
const RIM_LEDGE_INSET_MAX_M = 256;
const MAX_STANDABLE_SLOPE = 0.45;
const DRY_CLEARANCE_M = 0.5;
const SLOPE_EPS_M = 2.0;
const INV_TWO_SLOPE_EPS = 1 / (2 * SLOPE_EPS_M);
const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact

const PROBE_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [64, 0],
  [-64, 0],
  [0, 64],
  [0, -64],
  [160, 160],
  [-160, 160],
  [160, -160],
  [-160, -160],
];

/** Maximum trunk rows across the width (interior trunk lines + 2 optional rim express lines). */
export const MAX_TRANSIT_ROWS = 5;

export interface TransitLatticeLayout {
  readonly seed: number;
  readonly edgeSeed: number;
  readonly cellsS: number;
  readonly cellSpanS: number;
  readonly rowCount: number;
  /** Signed lattice indices `cellU` used in `st:<cellS>:<cellU>`. */
  readonly cellU: readonly number[];
  /** Base `u` coordinate (metres) for each row index `0..rowCount-1`. */
  readonly rowBaseU: readonly number[];
  /** Maximum radial jitter along `u` (metres) for each row index. */
  readonly rowJitterU: readonly number[];
  /** Whether row `r` is a rim-wall express terminal row. */
  readonly isRimRow: readonly boolean[];
  /** Ring-wrapping trunk `lineId` assigned to each row. */
  readonly rowLineId: readonly number[];
  /** Column stride for cross-ring feeder lines (`1` cross line id per crossing). */
  readonly crossStride: number;
  readonly crossLineBase: number;
  readonly hasRimLines: boolean;
  readonly rimCrestHeightM: number;
  readonly brokenRate: number;
  readonly degradedRate: number;
  readonly buriedRate: number;
}

interface SegmentRates {
  readonly broken: number;
  readonly degraded: number;
  readonly buried: number;
}

const CONDITION_RATES: Readonly<Record<Condition, SegmentRates>> = {
  pristine: { broken: 0, degraded: 0.05, buried: 0.15 },
  weathered: { broken: 0.1, degraded: 0.25, buried: 0.25 },
  failing: { broken: 0.35, degraded: 0.35, buried: 0.35 },
  wrecked: { broken: 0.65, degraded: 0.25, buried: 0.45 },
};

const layoutCache = new WeakMap<RingContext, TransitLatticeLayout>();
const stationCache = new WeakMap<RingContext, Map<number, TransitStation>>();

/** Minimum rim wall height required to hold an atmosphere (`12 * H = 102 km / gravityG`). */
export function minRimTerminalHeightM(gravityG: number): number {
  const safeG = Number.isFinite(gravityG) && gravityG > 0.05 ? gravityG : 1;
  return (RIM_MIN_SCALE_HEIGHTS * SCALE_HEIGHT_1G_M) / safeG;
}

/** Normalises continuous `[absS, u, h]` into a canonical wrapped `RingPos`. */
export function ringPosFromAbs(ctx: RingContext, absS: number, u: number, h: number): RingPos {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') {
    return {
      ts0: 0,
      s: 0,
      u: Number.isFinite(u) ? u : 0,
      h: Number.isFinite(h) ? h : 0,
    };
  }
  const circ = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM >= 0 ? ctx.halfWidthM : 0;
  const safeU = Number.isFinite(u) ? clamp(u, -halfW, halfW) : 0;
  const safeH = Number.isFinite(h) ? h : 0;
  if (
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    return { ts0: 0, s: 0, u: safeU, h: safeH };
  }
  const safeAbsS = Number.isFinite(absS) ? absS : 0;
  const wrappedS = safeAbsS >= 0 && safeAbsS < circ ? safeAbsS : floorMod(safeAbsS, circ);
  let ts0 = Math.floor(wrappedS * INV_TILE_BASE);
  let s = wrappedS - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s -= TILE_BASE_M;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= ctx.tilesAround0) {
    ts0 = floorMod(ts0, ctx.tilesAround0);
  }
  return { ts0, s, u: safeU, h: safeH };
}

/** Returns the continuous `[0, circumferenceM)` position along `s` for a `RingPos`. */
export function ringPosAbsS(pos: RingPos, circumferenceM: number): number {
  if (!pos || typeof pos !== 'object') return 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const raw = pos.ts0 * TILE_BASE_M + pos.s;
  if (Number.isFinite(raw)) {
    return raw >= 0 && raw < circumferenceM ? raw : floorMod(raw, circumferenceM);
  }
  const tilesAround = circumferenceM * INV_TILE_BASE;
  const wrappedTs0 = tilesAround > 0 ? floorMod(pos.ts0, tilesAround) : 0;
  const wrappedS = floorMod(pos.s, circumferenceM);
  return floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
}

function safeHypot(a: number, b: number): number {
  const sq = a * a + b * b;
  if (Number.isFinite(sq)) return dsqrt(sq);
  const scale = Math.max(Math.abs(a), Math.abs(b));
  if (!Number.isFinite(scale)) return Number.POSITIVE_INFINITY;
  if (scale === 0) return 0;
  const sa = a / scale;
  const sb = b / scale;
  return scale * dsqrt(sa * sa + sb * sb);
}

/** Computes or retrieves the cached scale-invariant transit lattice layout for `ctx`. */
export function getTransitLayout(ctx: RingContext): TransitLatticeLayout {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') {
    throw new RangeError('getTransitLayout: ctx and ctx.spec are required');
  }
  const cached = layoutCache.get(ctx);
  if (cached) return cached;

  const spec = ctx.spec;
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM >= 0 ? ctx.halfWidthM : 0;
  const minRimH = minRimTerminalHeightM(spec.gravityG);
  const rimWallH = Number.isFinite(spec.rimWallHeightM) ? spec.rimWallHeightM : 0;
  const rimCrestHeightM = Math.max(rimWallH, minRimH);
  const hasRimLines = circ > SMALL_RING_MAX_CIRC_M && rimWallH >= minRimH;

  let cellsS: number;
  let interiorU: readonly number[];
  let crossStride: number;

  if (circ <= SMALL_RING_MAX_CIRC_M) {
    // Small / Bishop class rings: 8–24 trunk stations around and 1–2 cross-ring connector lines.
    cellsS = clamp(Math.round(circ / 1_500_000), 8, 24);
    interiorU = circ <= 1.2e7 ? [0] : [-0.32 * halfW, 0.32 * halfW];
    crossStride = Math.max(4, Math.floor(cellsS / 2));
  } else {
    // Larger rings: 1 trunk hub per 1–4 builder cells along s + 3 interior trunks + rim express lines.
    const safeBuilderPeriod =
      Number.isFinite(ctx.builderPeriodS) && ctx.builderPeriodS > 0 ? ctx.builderPeriodS : 8;
    const builderCells = Math.max(8, safeBuilderPeriod);
    const builderStride = clamp(Math.ceil(builderCells / 256), 1, 4);
    cellsS = Math.max(8, Math.floor(builderCells / builderStride));
    interiorU = [-0.5 * halfW, 0, 0.5 * halfW];
    crossStride = Math.max(4, Math.round(cellsS / 16));
  }

  const cellSpanS = circ / cellsS;
  const rowCount = interiorU.length + (hasRimLines ? 2 : 0);
  const cellU: number[] = [];
  const rowBaseU: number[] = [];
  const rowJitterU: number[] = [];
  const isRimRow: boolean[] = [];
  const rowLineId: number[] = [];

  const rimInset = Math.min(RIM_LEDGE_INSET_MAX_M, halfW * 0.02);
  const maxInteriorJitter = Math.min(cellSpanS * 0.14, halfW * 0.12);

  if (hasRimLines) {
    cellU.push(-2);
    rowBaseU.push(-(halfW - rimInset));
    rowJitterU.push(0);
    isRimRow.push(true);
    rowLineId.push(10);
  }

  for (let i = 0; i < interiorU.length; i++) {
    const signedIdx =
      interiorU.length === 1 ? 0 : interiorU.length === 2 ? (i === 0 ? -1 : 1) : i - 1;
    cellU.push(signedIdx);
    rowBaseU.push(interiorU[i] as number);
    rowJitterU.push(maxInteriorJitter);
    isRimRow.push(false);
    rowLineId.push(i);
  }

  if (hasRimLines) {
    cellU.push(2);
    rowBaseU.push(halfW - rimInset);
    rowJitterU.push(0);
    isRimRow.push(true);
    rowLineId.push(11);
  }

  const safeSeed = typeof spec.seed === 'bigint' ? spec.seed : 0n;
  const safeGen = typeof spec.gen === 'string' ? spec.gen : '1-dev';
  const worldSeed = worldgenRootSeed({ seed: safeSeed, gen: safeGen });
  const transitSeed64 = deriveSeed(worldSeed, 'transit');
  const seed = seed32(transitSeed64);
  const edgeSeed = seed32(deriveSeed(transitSeed64, 'segments'));
  const rates = Object.hasOwn(CONDITION_RATES, spec.condition)
    ? CONDITION_RATES[spec.condition]
    : CONDITION_RATES.weathered;

  const layout: TransitLatticeLayout = {
    seed,
    edgeSeed,
    cellsS,
    cellSpanS,
    rowCount,
    cellU,
    rowBaseU,
    rowJitterU,
    isRimRow,
    rowLineId,
    crossStride,
    crossLineBase: 100,
    hasRimLines,
    rimCrestHeightM,
    brokenRate: rates.broken,
    degradedRate: rates.degraded,
    buriedRate: rates.buried,
  };
  layoutCache.set(ctx, layout);
  return layout;
}

/** Deterministic anchor `(absS, u)` in world coordinates for lattice cell `(col, rowIdx)`. */
export function stationAnchorSU(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  col: number,
  rowIdx: number,
): { absS: number; u: number } {
  const rowCode = (layout.cellU[rowIdx] ?? 0) + 16;
  const hS = hash2(layout.seed, col, rowCode * 31 + 1);
  const hU = hash2(layout.seed, col, rowCode * 31 + 2);
  const jS = (toUnit(hS) - 0.5) * 0.28 * layout.cellSpanS;
  const baseS = (col + 0.5) * layout.cellSpanS + jS;
  let absS = floorMod(baseS, ctx.spec.circumferenceM);
  if (ctx.spec.ends === 'caps') {
    absS = snapTransitAbsSToOneillLandStrip(ctx.spec, absS);
  }
  const baseU = layout.rowBaseU[rowIdx] ?? 0;
  const maxJu = layout.rowJitterU[rowIdx] ?? 0;
  const rawU = baseU + (toUnit(hU) - 0.5) * 2 * maxJu;
  const uLimit = (layout.isRimRow[rowIdx] ?? false) ? ctx.halfWidthM : ctx.halfWidthM * 0.85;
  const u = clamp(rawU, -uLimit, uLimit);
  return { absS, u };
}

/** Canonical undirected key order helper for edge hashing. */
export function transitSegmentState(
  layout: TransitLatticeLayout,
  colA: number,
  rowA: number,
  colB: number,
  rowB: number,
): TransitSegmentState {
  if (layout.brokenRate <= 0 && layout.degradedRate <= 0) return 'intact';
  const swap = colB < colA || (colB === colA && rowB < rowA);
  const c0 = swap ? colB : colA;
  const r0 = swap ? rowB : rowA;
  const c1 = swap ? colA : colB;
  const r1 = swap ? rowA : rowB;
  const keyA = ((c0 & 0xffff) << 4) | (r0 & 0xf);
  const keyB = ((c1 & 0xffff) << 4) | (r1 & 0xf);
  const roll = toUnit(hash2(layout.edgeSeed, keyA, keyB));
  if (roll < layout.brokenRate) return 'broken';
  if (roll < layout.brokenRate + layout.degradedRate) return 'degraded';
  return 'intact';
}

function slopeAtAbs(ctx: RingContext, absS: number, u: number): { h: number; slope: number } {
  const pCenter = ringPosFromAbs(ctx, absS, u, 0);
  const h = heightAt(ctx, pCenter.ts0, pCenter.s, pCenter.u);
  const pSp = ringPosFromAbs(ctx, absS + SLOPE_EPS_M, u, 0);
  const pSm = ringPosFromAbs(ctx, absS - SLOPE_EPS_M, u, 0);
  const hSp = heightAt(ctx, pSp.ts0, pSp.s, pSp.u);
  const hSm = heightAt(ctx, pSm.ts0, pSm.s, pSm.u);
  const pUp = ringPosFromAbs(ctx, absS, u + SLOPE_EPS_M, 0);
  const pUm = ringPosFromAbs(ctx, absS, u - SLOPE_EPS_M, 0);
  const hUp = heightAt(ctx, pUp.ts0, pUp.s, pUp.u);
  const hUm = heightAt(ctx, pUm.ts0, pUm.s, pUm.u);
  const ds = (hSp - hSm) * INV_TWO_SLOPE_EPS;
  const du = (hUp - hUm) * INV_TWO_SLOPE_EPS;
  return { h, slope: safeHypot(ds, du) };
}

function nodeLineIds(layout: TransitLatticeLayout, col: number, rowIdx: number): number[] {
  const lineIds = [layout.rowLineId[rowIdx] ?? 0];
  if (col % layout.crossStride === 0) {
    const crossId = layout.crossLineBase + Math.floor(col / layout.crossStride);
    if (!lineIds.includes(crossId)) lineIds.push(crossId);
  }
  return lineIds;
}

/** Materialises and caches one `TransitStation` record at `(col, rowIdx)`. */
export function materializeStation(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  col: number,
  rowIdx: number,
): TransitStation {
  let map = stationCache.get(ctx);
  if (!map) {
    map = new Map();
    stationCache.set(ctx, map);
  }
  const cacheKey = col * MAX_TRANSIT_ROWS + rowIdx;
  const hit = map.get(cacheKey);
  if (hit) return hit;

  const cu = layout.cellU[rowIdx] ?? 0;
  const id = `st:${col}:${cu}`;
  const nameSeed = hash2(layout.seed ^ 0x9e3779b9, col, cu + 32) >>> 0;
  const lineIds = nodeLineIds(layout, col, rowIdx);
  const { absS, u } = stationAnchorSU(ctx, layout, col, rowIdx);

  let station: TransitStation;
  if (layout.isRimRow[rowIdx]) {
    const rimPos = ringPosFromAbs(ctx, absS, u, layout.rimCrestHeightM);
    station = {
      id,
      kind: 'rim-terminal',
      nameSeed,
      surfacePos: rimPos,
      vaultPos: rimPos,
      lineIds,
      accessibleFromSurface: true,
    };
  } else {
    const buriedRoll = toUnit(hash2(layout.seed ^ 0x517cc1b7, col, cu + 64));
    const dryCutoff = ctx.waterLevelM + DRY_CLEARANCE_M;
    const optionBBands = resolveTransitOptionBBandPairs(ctx.spec);
    const customGen = resolveNonDefaultGenerator(ctx.spec);
    let foundDry = false;
    let dryS = absS;
    let dryU = u;
    let dryH = ctx.waterLevelM;

    if (buriedRoll >= layout.buriedRate) {
      for (let i = 0; i < PROBE_OFFSETS.length; i++) {
        const off = PROBE_OFFSETS[i] as readonly [number, number];
        const pS = absS + off[0];
        if (optionBBands > 0 && isTransitPosInOneillOptionBWindow(ctx.spec, pS)) continue;
        const pU = clamp(u + off[1], -ctx.halfWidthM * 0.9, ctx.halfWidthM * 0.9);
        const probe = slopeAtAbs(ctx, pS, pU);
        if (probe.h > dryCutoff && probe.slope <= MAX_STANDABLE_SLOPE) {
          if (customGen !== null) {
            const pPos = ringPosFromAbs(ctx, pS, pU, probe.h);
            const mat = customGen.materialAt(ctx, pPos.ts0, pPos.s, pPos.u, probe.h);
            if (mat === ctx.materialIds.water || mat === ctx.materialIds.foundation) continue;
          }
          foundDry = true;
          dryS = pS;
          dryU = pU;
          dryH = probe.h;
          break;
        }
      }
    }

    if (foundDry) {
      const surfacePos = ringPosFromAbs(ctx, dryS, dryU, dryH);
      const vaultH =
        foundationHeightAt(ctx, surfacePos.ts0, surfacePos.s, surfacePos.u) +
        FOUNDATION_SHELL_MARGIN_M;
      const vaultPos: RingPos = {
        ts0: surfacePos.ts0,
        s: surfacePos.s,
        u: surfacePos.u,
        h: vaultH,
      };
      station = {
        id,
        kind: 'surface-hub',
        nameSeed,
        surfacePos,
        vaultPos,
        lineIds,
        accessibleFromSurface: true,
      };
    } else {
      const basePos = ringPosFromAbs(ctx, absS, u, 0);
      const surfaceH = heightAt(ctx, basePos.ts0, basePos.s, basePos.u);
      const surfacePos: RingPos = {
        ts0: basePos.ts0,
        s: basePos.s,
        u: basePos.u,
        h: surfaceH,
      };
      const vaultH =
        foundationHeightAt(ctx, basePos.ts0, basePos.s, basePos.u) + FOUNDATION_SHELL_MARGIN_M;
      const vaultPos: RingPos = {
        ts0: basePos.ts0,
        s: basePos.s,
        u: basePos.u,
        h: vaultH,
      };
      const kind: TransitStationKind = 'buried-undercroft';
      station = {
        id,
        kind,
        nameSeed,
        surfacePos,
        vaultPos,
        lineIds,
        accessibleFromSurface: false,
      };
    }
  }

  // Internal repair-site surveys bypass the public readiness guards. Never
  // let a provisional probe poison subsequent queries on this context.
  if (!needsWorldGeneratorLoad(ctx.spec)) map.set(cacheKey, station);
  return station;
}

/** Parses a canonical `st:<cellS>:<cellU>` station ID into grid coordinates, or `null`. */
export function parseStationId(
  layout: TransitLatticeLayout,
  id: string,
): { col: number; rowIdx: number } | null {
  if (!layout || typeof id !== 'string' || !id.startsWith('st:')) return null;
  const second = id.indexOf(':', 3);
  if (second <= 3 || second >= id.length - 1) return null;
  if (id.indexOf(':', second + 1) !== -1) return null;
  const colStr = id.slice(3, second);
  const cuStr = id.slice(second + 1);
  const col = Number(colStr);
  const cu = Number(cuStr);
  if (
    !Number.isSafeInteger(col) ||
    col < 0 ||
    col >= layout.cellsS ||
    !Number.isInteger(cu) ||
    String(col) !== colStr ||
    String(cu) !== cuStr
  ) {
    return null;
  }
  const rowIdx = layout.cellU.indexOf(cu);
  if (rowIdx < 0) return null;
  return { col, rowIdx };
}

/** Looks up one transit station by its canonical `id`, or `null` if unknown. */
export function stationById(ctx: RingContext, id: string): TransitStation | null {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') return null;
  // Never persist ring-v1 probes in a custom ring's station cache. Callers can
  // retry on the same context after awaiting ensureGeneratorForSpec(ctx.spec).
  if (needsWorldGeneratorLoad(ctx.spec)) return null;
  const layout = getTransitLayout(ctx);
  const parsed = parseStationId(layout, id);
  if (!parsed) return null;
  return materializeStation(ctx, layout, parsed.col, parsed.rowIdx);
}

/**
 * Returns every transit station whose `surfacePos` lies within `radiusM` horizontally along the
 * ring surface from `centre`, sorted ascending by distance (`id` tie-break).
 */
export function stationsNear(
  ctx: RingContext,
  centre: RingPos,
  radiusM: number,
): readonly TransitStation[] {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !centre ||
    typeof centre !== 'object' ||
    !Number.isFinite(radiusM) ||
    !(radiusM >= 0) ||
    !Number.isFinite(centre.ts0) ||
    !Number.isFinite(centre.s) ||
    !Number.isFinite(centre.u)
  ) {
    return [];
  }

  const circ = ctx.spec.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0 || needsWorldGeneratorLoad(ctx.spec)) return [];
  const layout = getTransitLayout(ctx);
  const centreS = ringPosAbsS(centre, circ);
  const centreU = centre.u;
  const safeCentre = Number.isFinite(centre.ts0 * TILE_BASE_M + centre.s)
    ? centre
    : ringPosFromAbs(ctx, centreS, centreU, 0);
  const maxProbePadM = Math.min(256, layout.cellSpanS * 0.25);
  const optionBSnapPadM = maxTransitOptionBSnapM(circ, resolveTransitOptionBBandPairs(ctx.spec));
  const sSearchM = radiusM + layout.cellSpanS * 0.25 + maxProbePadM + optionBSnapPadM;

  const fullSweep = sSearchM * 2 >= circ;
  const colsSpan = fullSweep
    ? layout.cellsS
    : Math.min(layout.cellsS, Math.ceil((sSearchM * 2) / layout.cellSpanS) + 2);
  const startCol = fullSweep ? 0 : Math.floor((centreS - sSearchM) / layout.cellSpanS);

  const halfCirc = circ * 0.5;
  const probeBoundM = 161;
  const rBound = radiusM + 1e-5;
  const rBoundSq = rBound * rBound;
  const hits: { station: TransitStation; distM: number }[] = [];
  for (let r = 0; r < layout.rowCount; r++) {
    const baseU = layout.rowBaseU[r] ?? 0;
    const jU = (layout.rowJitterU[r] ?? 0) + maxProbePadM;
    if (centreU < baseU - jU - radiusM || centreU > baseU + jU + radiusM) continue;

    for (let k = 0; k < colsSpan; k++) {
      const rawCol = startCol + k;
      const col = rawCol >= 0 && rawCol < layout.cellsS ? rawCol : floorMod(rawCol, layout.cellsS);
      const anchor = stationAnchorSU(ctx, layout, col, r);
      let aDs = anchor.absS - centreS;
      if (aDs > halfCirc) aDs -= circ;
      else if (aDs < -halfCirc) aDs += circ;
      const absDs = aDs < 0 ? -aDs : aDs;
      const aDu = anchor.u - centreU;
      const absDu = aDu < 0 ? -aDu : aDu;
      const minDs = absDs > probeBoundM ? absDs - probeBoundM : 0;
      const minDu = absDu > probeBoundM ? absDu - probeBoundM : 0;
      if (Number.isFinite(rBoundSq)) {
        if (minDs * minDs + minDu * minDu > rBoundSq) continue;
      } else if (safeHypot(minDs, minDu) > rBound) {
        continue;
      }

      const st = materializeStation(ctx, layout, col, r);
      const ds = deltaPosS(safeCentre, st.surfacePos, circ);
      const du = st.surfacePos.u - centreU;
      const distM = safeHypot(ds, du);
      if (distM <= radiusM) {
        hits.push({ station: st, distM });
      }
    }
  }

  hits.sort((a, b) => {
    if (a.distM !== b.distM) return a.distM - b.distM;
    return a.station.id < b.station.id ? -1 : a.station.id > b.station.id ? 1 : 0;
  });

  const out: TransitStation[] = new Array(hits.length);
  for (let i = 0; i < hits.length; i++) {
    out[i] = (hits[i] as { station: TransitStation; distM: number }).station;
  }
  return out;
}
