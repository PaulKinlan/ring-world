// O'Neill Option B glass-strip exclusion, Land-Strip snapping & pluggable-generator grounding
// for Builder lore monuments & site inscriptions (`packages/worldgen/src/lore/option-b.ts`).
// Pure @arcward/detmath + @arcward/core arithmetic, zero per-call heap allocations on hot paths,
// and 100% identity bypass for open rings so `'ring-v1'` golden & WASM parity stays bit-exact.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { heightAt, materialAt } from '../terrain/layers.ts';

/** Classic Island Three Option B alternating land/window pair count (`6` strips -> `3L+3W`). */
const DEFAULT_OPTION_B_BAND_PAIRS = 3;

/** Maximum alternating O'Neill Option B land/window pair count honored by lore placement. */
export const MAX_LORE_OPTION_B_PAIRS = 12;

/**
 * Phase half-width margin around Option B land/window boundaries (`2.5%` of each land+window pair),
 * matching `BAND_MULLION_HALF_PHASE` in `oneill-banded-v1.ts` so zero Builder monuments or
 * inscriptions ever spawn on transparent glazing or structural mullion sills.
 */
export const LORE_ONEILL_SEAM_MARGIN_PHASE = 0.025;

/** Extra phase inset past the mullion seam when snapping a glass-bay monument onto a Land Strip. */
const SNAP_INSET_PHASE = 0.02;
const INV_TILE_BASE = 1 / TILE_BASE_M;

const DRY_PROBE_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [32, 0],
  [-32, 0],
  [0, 32],
  [0, -32],
  [96, 0],
  [-96, 0],
  [0, 96],
  [0, -96],
];

/** Result of grounding a lore monument/inscription site onto active generator terrain & Land Strips. */
export interface GroundedLoreSite {
  readonly pos: RingPos;
  readonly absS: number;
  readonly onDryLand: boolean;
  readonly snappedFromOptionBWindow: boolean;
}

/**
 * Resolves the active O'Neill Option B alternating land/window pair count for lore placement:
 * - Open rings (`ends !== 'caps'`): `0` (Option B exclusion inactive).
 * - Even `bands >= 2` (canonical `ring-spec.ts` contract, e.g. `6` -> `3` pairs of `3L+3W`).
 * - Odd `bands >= 3` (defensive pair-count compatibility, e.g. `3` -> `3` pairs of `3L+3W`).
 * - `bands <= 1` or omitted: `3` pairs when `generator === 'oneill-banded-v1'`, else `0` (Option A).
 */
export function resolveLoreOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_LORE_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Overflow- and precision-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`,
 * staying exact at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapLoreAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  let wrapped: number;
  if (Math.abs(ts0) <= 1e13 && Math.abs(s) <= 1e15) {
    wrapped = floorMod(ts0 * TILE_BASE_M + s, circumferenceM);
  } else {
    const tilesPerRing = circumferenceM / TILE_BASE_M;
    const tsPart =
      Number.isInteger(tilesPerRing) && tilesPerRing > 0
        ? floorMod(ts0, tilesPerRing) * TILE_BASE_M
        : floorMod(floorMod(ts0, circumferenceM) * TILE_BASE_M, circumferenceM);
    const sPart = floorMod(s, circumferenceM);
    wrapped = floorMod(tsPart + sPart, circumferenceM);
  }
  if (!Number.isFinite(wrapped) || wrapped === 0) return 0;
  return wrapped;
}

/**
 * Allocation-free check whether normalized circumferential coordinate `sNorm` lies inside an
 * O'Neill Option B transparent glass strip (`phase >= 0.5`) or its structural mullion seam margin
 * (`phase < seamMargin` or `phase >= 0.5 - seamMargin`).
 */
export function isLorePhaseInOptionBWindow(
  sNorm: number,
  bandPairs: number,
  seamMarginPhase = LORE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return false;
  if (!Number.isFinite(sNorm)) return true;
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const sFrac = floorMod(sNorm, 1);
  const phase = floorMod(sFrac * bandPairs, 1);
  return phase >= 0.5 - margin || phase < margin;
}

/**
 * True when continuous circumferential position `absSM` lies inside an O'Neill Option B
 * transparent glass strip or structural mullion seam margin for `spec`.
 */
export function isLorePosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  absSM: number,
  seamMarginPhase = LORE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveLoreOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return true;
  const sNorm = floorMod(absSM, C) / C;
  return isLorePhaseInOptionBWindow(sNorm, pairs, seamMarginPhase);
}

/**
 * Multi-tile `RingPos` Option B window-bay check using precision-safe `wrapLoreAbsS`.
 */
export function isLoreRingPosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  seamMarginPhase = LORE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveLoreOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return true;
  }
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0) return true;
  const wrappedS = wrapLoreAbsS(pos.ts0, pos.s, C);
  return isLorePhaseInOptionBWindow(wrappedS / C, pairs, seamMarginPhase);
}

/**
 * Deterministically snaps any Option B glass-strip or mullion-seam circumferential coordinate
 * `absSM` along the shortest cylindrical arc onto the nearest solid Land Strip interior
 * (`[margin + inset, 0.5 - margin - inset]`). Returns wrapped `absSM` unchanged for open rings,
 * Option A cylinders, and coordinates already safely inside a Land Strip.
 */
export function snapLoreAbsSToOneillLandStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  absSM: number,
  seamMarginPhase = LORE_ONEILL_SEAM_MARGIN_PHASE,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 0;
  const C = spec.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return 0;
  const rawWrapped = absSM >= 0 && absSM < C ? absSM : floorMod(absSM, C);
  const wrapped = rawWrapped === 0 ? 0 : rawWrapped;
  const pairs = resolveLoreOptionBBandPairs(spec);
  if (pairs <= 0) return wrapped;

  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const sFrac = wrapped / C;
  const scaled = sFrac * pairs;
  const pairIdx = Math.floor(scaled);
  const phase = scaled - pairIdx;

  if (phase >= margin && phase < 0.5 - margin) {
    return wrapped;
  }

  const safeLow = Math.min(0.25, margin + SNAP_INSET_PHASE);
  const safeHigh = Math.max(0.25, 0.5 - margin - SNAP_INSET_PHASE);
  let targetScaled: number;
  if (phase < margin) {
    targetScaled = pairIdx + safeLow;
  } else if (phase < 0.75) {
    targetScaled = pairIdx + safeHigh;
  } else {
    targetScaled = pairIdx + 1 + safeLow;
  }
  return floorMod(targetScaled / pairs, 1) * C;
}

function posFromAbsS(ctx: RingContext, absS: number, u: number, h: number): RingPos {
  const C = ctx.spec.circumferenceM;
  const wrapped = absS >= 0 && absS < C ? absS : floorMod(absS, C);
  let ts0 = Math.floor(wrapped * INV_TILE_BASE);
  let s = wrapped - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= ctx.tilesAround0) {
    ts0 = floorMod(ts0, ctx.tilesAround0);
  }
  return { ts0, s, u, h };
}

/**
 * Grounds a Builder monument/inscription site `pos` onto the active pluggable generator's terrain
 * (`resolveNonDefaultGenerator(ctx.spec)` / `heightAt`), snapping any Option B glass-strip or
 * mullion-seam coordinates onto the nearest solid Land Strip and probing locally for dry non-water,
 * non-foundation ground.
 */
export function groundLoreSitePos(ctx: RingContext, pos: RingPos): GroundedLoreSite {
  const C =
    Number.isFinite(ctx.spec.circumferenceM) && ctx.spec.circumferenceM > 0
      ? ctx.spec.circumferenceM
      : 1;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const validPos = !!pos && typeof pos === 'object' && !Array.isArray(pos);
  const safeTs0 = validPos && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = validPos && Number.isFinite(pos.s) ? pos.s : 0;
  const safeU = validPos && Number.isFinite(pos.u) ? clamp(pos.u, -halfW, halfW) : 0;
  const wrappedS = wrapLoreAbsS(safeTs0, safeS, C);

  const optionBBands = resolveLoreOptionBBandPairs(ctx.spec);
  const snappedFromOptionBWindow =
    optionBBands > 0 && isLorePosInOneillOptionBWindow(ctx.spec, wrappedS);
  const anchorS = snappedFromOptionBWindow
    ? snapLoreAbsSToOneillLandStrip(ctx.spec, wrappedS)
    : wrappedS;

  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const ids = ctx.materialIds;

  for (let i = 0; i < DRY_PROBE_OFFSETS.length; i++) {
    const off = DRY_PROBE_OFFSETS[i] as readonly [number, number];
    const candS = floorMod(anchorS + off[0], C);
    if (optionBBands > 0 && isLorePosInOneillOptionBWindow(ctx.spec, candS)) continue;
    const candU = clamp(safeU + off[1], -halfW * 0.95, halfW * 0.95);
    const p = posFromAbsS(ctx, candS, candU, 0);
    const h = customGen ? customGen.heightAt(ctx, p.ts0, p.s, p.u) : heightAt(ctx, p.ts0, p.s, p.u);
    if (!Number.isFinite(h) || h <= ctx.waterLevelM) continue;
    const mat = customGen
      ? customGen.materialAt(ctx, p.ts0, p.s, p.u, h)
      : materialAt(ctx, p.ts0, p.s, p.u);
    if (mat === ids.water || mat === ids.foundation) continue;
    return {
      pos: { ts0: p.ts0, s: p.s, u: p.u, h },
      absS: candS,
      onDryLand: true,
      snappedFromOptionBWindow,
    };
  }

  // Fallback on ocean-dominated sites: still return exact active-generator elevation on Land Strip.
  const baseP = posFromAbsS(ctx, anchorS, safeU, 0);
  const baseH = customGen
    ? customGen.heightAt(ctx, baseP.ts0, baseP.s, baseP.u)
    : heightAt(ctx, baseP.ts0, baseP.s, baseP.u);
  return {
    pos: {
      ts0: baseP.ts0,
      s: baseP.s,
      u: baseP.u,
      h: Number.isFinite(baseH) ? baseH : 0,
    },
    absS: anchorS,
    onDryLand: false,
    snappedFromOptionBWindow,
  };
}
