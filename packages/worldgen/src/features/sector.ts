// Sector-scale notable feature finder (task worldgen-notable-features, design 20).
// Builds top landforms for sector `(i, j)` with lattice dimensions derived strictly
// from sector size `S = sectorSizeM(ctx.spec)` and zero dependency on neighbouring sectors.
import {
  FEATURE_KIND_IDS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingSpec,
  type SectorFeatures,
} from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, seed32 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { evalBaseHeightNormalised } from '../terrain/layers.ts';
import { clearCarveSet } from '../water/carve/point-cache.ts';
import { type ProvinceCarve, provinceCarve } from '../water/carve/prepare.ts';
import { type CarveSet, createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import { fineCarveBlockAt } from '../water/fine/carve.ts';
import { needsFineLattice } from '../water/fine/sublattice.ts';
import { provinceIdAt, provinceNode, unitS } from '../water/network/province.ts';
import {
  analyseStencil,
  baseHeightAtAbs,
  collectBlockWaterfalls,
  computeNameSeed,
  evalStencilHeightsInto,
  evalVistaEye17,
  makeNormPos,
  probeAdjacentWaterM,
  probeStandableAbs,
  type StandableProbe,
  scoreShoreFeature,
  scoreWaterfallFeature,
  shortestDeltaS,
  snapToStandableNear,
  type WaterfallCandidate,
} from './probe.ts';
import {
  isFeatureInOneillOptionBWindow,
  resolveFeatureOptionBBandPairs,
  resolveFeatureProfileForSpec,
} from './profiles.ts';
import {
  type CoarseCandidate,
  collectSectorCandidates,
  createCandidatePools,
} from './sector-candidates.ts';
import {
  probeAdjacentWaterInSet,
  probeStandableInSet,
  snapToStandableNearInSet,
} from './walk-probe.ts';
import { fillAndScanSectorWasm } from './wasm/runtime.ts';

export interface SectorBounds {
  readonly i: number;
  readonly j: number;
  readonly sectorSizeM: number;
  readonly sStart: number;
  readonly sEnd: number;
  readonly uStart: number;
  readonly uEnd: number;
}

interface RefinedCandidate {
  readonly targetKind: FeatureKind;
  readonly kind: FeatureKind;
  readonly probe: StandableProbe;
  readonly baseScore: number;
  readonly vistaScore: number;
  readonly prominenceM: number;
  readonly reliefM: number;
}

const TARGET_LATTICE_SAMPLES = 1500;
const MAX_SECTOR_FEATURES = 24;
const SECTOR_CACHE_LIMIT = 64;
const MAX_CACHED_RINGS = 2;
const MAX_SECTOR_CARVE_SPAN_M = 32768;
const SECTOR_CARVE_PAD_M = 256;
const sectorCarveSet = createCarveSet();
const sectorStencilScratch = new Float64Array(8);
const sectorXsScratch = new Float64Array(128);
const sectorYsScratch = new Float64Array(48);
const sectorHeightsScratch = new Float64Array(128 * 48);
const sectorColMaskScratch = new Uint8Array(128);
const candidatePools = createCandidatePools();

// Bounded ring-scoped LRU cache storing immutable SectorFeatures (prevents WeakMap misses on
// fresh RingContext objects while capping cross-ring residency to MAX_CACHED_RINGS * 64 entries).
const ringSectorCache = new Map<string, Map<string, SectorFeatures>>();
const customGenSectorCache = new WeakMap<RingContext, Map<string, SectorFeatures>>();
let lastRingCacheKey = '';
let lastRingCache: Map<string, SectorFeatures> | null = null;
let lastRingCacheCtx: RingContext | null = null;
let lastKeyRingKey = '';
let lastKeyC = 0;
let lastKeyW = 0;
let lastKeyR = 0;
let lastKeyEnds: string | undefined;
let lastKeyBands: number | undefined;
let lastKeyGen: string | undefined;
let lastKeyHalfW = 0;
let lastKeyWater = 0;
let lastKeyTiles = 0;
let lastKeyBSeed = 0;
let lastKeyFSeed = 0;
let lastKeyRSeed = 0;
let lastKeyPSeed = 0;
let lastKeySea = 0;
let lastKeyPPer = 0;

/** Clears the cross-context ring sector cache (for deterministic WASM vs TS parity tests). */
export function clearSectorFeatureCacheForTest(): void {
  ringSectorCache.clear();
  lastRingCacheKey = '';
  lastRingCache = null;
  lastRingCacheCtx = null;
}

/** Compute deterministic bounds of sector `(i, j)` matching `docs/decisions/2026-12-08-sector-grid-geometry.md`. */
export function sectorBoundsFor(spec: RingSpec, i: number, j: number): SectorBounds {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('sectorBoundsFor: spec must be an object');
  }
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    throw new RangeError(
      `sectorBoundsFor: circumferenceM (${spec.circumferenceM}) must be finite and positive`,
    );
  }
  if (!Number.isFinite(spec.widthM) || spec.widthM <= 0) {
    throw new RangeError(`sectorBoundsFor: widthM (${spec.widthM}) must be finite and positive`);
  }
  const S = sectorSizeM(spec);
  if (!Number.isFinite(S) || S <= 0) {
    throw new RangeError(`sectorBoundsFor: sectorSizeM (${S}) must be finite and positive`);
  }
  const countS = Math.ceil(spec.circumferenceM / S);
  if (
    !Number.isSafeInteger(countS) ||
    countS < 1 ||
    !Number.isSafeInteger(i) ||
    !Number.isSafeInteger(j) ||
    i < 0 ||
    i >= countS
  ) {
    throw new RangeError(`sectorFeatures: sector (${i}, ${j}) out of range [0..${countS - 1}]`);
  }
  const normI = i === 0 ? 0 : i;
  const normJ = j === 0 ? 0 : j;
  const sStart = normI * S;
  const sEnd = Math.min((normI + 1) * S, spec.circumferenceM);
  const halfW = spec.widthM * 0.5;
  const uStart = Math.max((normJ - 0.5) * S, -halfW);
  const uEnd = Math.min((normJ + 0.5) * S, halfW);
  if (sEnd <= sStart || uEnd <= uStart) {
    throw new RangeError(`sectorFeatures: sector (${normI}, ${normJ}) has empty bounds`);
  }
  return { i: normI, j: normJ, sectorSizeM: S, sStart, sEnd, uStart, uEnd };
}

/** Pick coarse lattice dimensions strictly from `(lenS, lenU)` without reading `ringClass`. */
function sectorLatticeLayout(lenS: number, lenU: number) {
  const safeU = Math.max(1, lenU);
  const aspect = clamp(lenS / safeU, 0.1, 100);
  const ny = Math.max(10, Math.min(48, Math.round(Math.sqrt(TARGET_LATTICE_SAMPLES / aspect))));
  const nx = Math.max(10, Math.min(128, Math.round(TARGET_LATTICE_SAMPLES / ny)));
  const stepS = lenS / nx;
  const stepU = lenU / ny;
  const minStep = Math.min(stepS, stepU);
  let coarseOctaves = 3;
  if (minStep < 256) coarseOctaves = 7;
  else if (minStep < 512) coarseOctaves = 6;
  else if (minStep < 1024) coarseOctaves = 5;
  else if (minStep < 2048) coarseOctaves = 4;
  return { nx, ny, stepS, stepU, coarseOctaves };
}

function ringFeatureCacheKey(ctx: RingContext): string {
  const s = ctx.spec;
  return `${ctx.ringKey}|${s.circumferenceM}|${s.widthM}|${s.radiusM}|${s.ends ?? ''}|${s.bands ?? ''}|${s.generator ?? ''}|${ctx.halfWidthM}|${ctx.waterLevelM}|${ctx.tilesAround0}|${ctx.builderSeed}|${ctx.fbmSeed}|${ctx.ridgedSeed}|${ctx.provinceSeed}|${ctx.builderSeaOffset}|${ctx.provincePeriodS}`;
}

function getCache(ctx: RingContext, hasCustomGen: boolean): Map<string, SectorFeatures> {
  if (hasCustomGen) {
    let cache = customGenSectorCache.get(ctx);
    if (!cache) {
      cache = new Map();
      customGenSectorCache.set(ctx, cache);
    }
    return cache;
  }
  const s = ctx.spec;
  if (
    lastRingCache !== null &&
    lastRingCacheCtx === ctx &&
    ctx.ringKey === lastKeyRingKey &&
    s.circumferenceM === lastKeyC &&
    s.widthM === lastKeyW &&
    s.radiusM === lastKeyR &&
    s.ends === lastKeyEnds &&
    s.bands === lastKeyBands &&
    s.generator === lastKeyGen &&
    ctx.halfWidthM === lastKeyHalfW &&
    ctx.waterLevelM === lastKeyWater &&
    ctx.tilesAround0 === lastKeyTiles &&
    ctx.builderSeed === lastKeyBSeed &&
    ctx.fbmSeed === lastKeyFSeed &&
    ctx.ridgedSeed === lastKeyRSeed &&
    ctx.provinceSeed === lastKeyPSeed &&
    ctx.builderSeaOffset === lastKeySea &&
    ctx.provincePeriodS === lastKeyPPer
  ) {
    return lastRingCache;
  }
  const recordLastRing = (c: Map<string, SectorFeatures>): Map<string, SectorFeatures> => {
    lastRingCache = c;
    lastRingCacheCtx = ctx;
    lastKeyRingKey = ctx.ringKey;
    lastKeyC = s.circumferenceM;
    lastKeyW = s.widthM;
    lastKeyR = s.radiusM;
    lastKeyEnds = s.ends;
    lastKeyBands = s.bands;
    lastKeyGen = s.generator;
    lastKeyHalfW = ctx.halfWidthM;
    lastKeyWater = ctx.waterLevelM;
    lastKeyTiles = ctx.tilesAround0;
    lastKeyBSeed = ctx.builderSeed;
    lastKeyFSeed = ctx.fbmSeed;
    lastKeyRSeed = ctx.ridgedSeed;
    lastKeyPSeed = ctx.provinceSeed;
    lastKeySea = ctx.builderSeaOffset;
    lastKeyPPer = ctx.provincePeriodS;
    return c;
  };
  const key = ringFeatureCacheKey(ctx);
  if (key === lastRingCacheKey && lastRingCache !== null) {
    return recordLastRing(lastRingCache);
  }
  let cache = ringSectorCache.get(key);
  if (cache) {
    ringSectorCache.delete(key);
    ringSectorCache.set(key, cache);
  } else {
    if (ringSectorCache.size >= MAX_CACHED_RINGS) {
      const oldestKey = ringSectorCache.keys().next().value;
      if (oldestKey !== undefined) ringSectorCache.delete(oldestKey);
    }
    cache = new Map();
    ringSectorCache.set(key, cache);
  }
  lastRingCacheKey = key;
  return recordLastRing(cache);
}

/**
 * Compute and rank the notable sector-scale landforms of sector `(i, j)`.
 * Completely deterministic and independent of any neighbouring sector evaluation.
 */
export function sectorFeatures(ctx: RingContext, i: number, j: number): SectorFeatures {
  if (
    !ctx?.spec ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    throw new RangeError('sectorFeatures: ctx must have valid finite positive ring bounds');
  }
  const bounds = sectorBoundsFor(ctx.spec, i, j);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const cache = getCache(ctx, customGen !== null);
  const cacheKey = `${bounds.i}/${bounds.j}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const { sStart, sEnd, uStart, uEnd } = bounds;
  const lenS = sEnd - sStart;
  const lenU = uEnd - uStart;
  const { nx, ny, stepS, stepU, coarseOctaves } = sectorLatticeLayout(lenS, lenU);
  const C = ctx.spec.circumferenceM;

  // Reuse module-level scratch buffers for the coarse lattice (never leaked across calls).
  const heights = sectorHeightsScratch;
  const xs = sectorXsScratch;
  const ys = sectorYsScratch;
  const colMask = sectorColMaskScratch;
  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);
  for (let ix = 0; ix < nx; ix++) {
    const ax = sStart + (ix + 0.5) * stepS;
    xs[ix] = ax;
    colMask[ix] = optionBBands > 0 && isFeatureInOneillOptionBWindow(ctx.spec, ax) ? 1 : 0;
  }
  const rimPad = Math.min(4, ctx.halfWidthM * 0.5);
  for (let iy = 0; iy < ny; iy++) {
    ys[iy] = clamp(uStart + (iy + 0.5) * stepU, -ctx.halfWidthM + rimPad, ctx.halfWidthM - rimPad);
  }

  const featureProfile = resolveFeatureProfileForSpec(ctx.spec);
  const shoreMaxHeightM = featureProfile ? featureProfile.shoreMaxHeightM : 240;

  let wasmScan: ReturnType<typeof fillAndScanSectorWasm> = null;
  if (customGen !== null) {
    for (let iy = 0; iy < ny; iy++) {
      const u = ys[iy] as number;
      const rowOff = iy * nx;
      for (let ix = 0; ix < nx; ix++) {
        const nPos = makeNormPos(ctx, xs[ix] as number, u, 0);
        heights[rowOff + ix] = customGen.heightAt(ctx, nPos.ts0, nPos.s, nPos.u);
      }
    }
  } else {
    wasmScan = fillAndScanSectorWasm(ctx, xs, ys, colMask, nx, ny, coarseOctaves, heights);
    if (wasmScan === null) {
      for (let iy = 0; iy < ny; iy++) {
        const u = ys[iy] as number;
        const rowOff = iy * nx;
        for (let ix = 0; ix < nx; ix++) {
          const nPos = makeNormPos(ctx, xs[ix] as number, u, 0);
          heights[rowOff + ix] = evalBaseHeightNormalised(
            ctx,
            nPos.ts0,
            nPos.s,
            nPos.u,
            coarseOctaves,
          );
        }
      }
    }
  }

  const minSepM = Math.max(250, Math.min(lenS, lenU) * 0.045);
  const minSepSq = minSepM * minSepM;
  collectSectorCandidates(
    candidatePools,
    wasmScan,
    ctx.waterLevelM,
    heights,
    xs,
    ys,
    colMask,
    nx,
    ny,
    minSepSq,
    C,
  );

  // Gather candidate pool cleanly in canonical kind order.
  const pool: CoarseCandidate[] = [];
  for (const arr of [
    candidatePools.peak,
    candidatePools.ridge,
    candidatePools.canyon,
    candidatePools.basin,
    candidatePools.vista,
    candidatePools.shore,
  ]) {
    for (let aIdx = 0; aIdx < arr.length; aIdx++) pool.push(arr[aIdx] as CoarseCandidate);
  }
  const steepCells = candidatePools.steep;

  // Refine candidates at full TERRAIN_OCTAVES and confirm dry standability.
  const refineSpan = clamp(Math.min(stepS, stepU) * 0.3, 80, 1200);
  const refineOctaves = Math.min(8, coarseOctaves + 3);
  const snapRadius = clamp(Math.min(stepS, stepU) * 0.45, 24, 480);
  const uMargin = Math.min(2, lenU * 0.25);
  const sMargin = Math.min(2, lenS * 0.25);
  const uSafeMin = Math.max(uStart + uMargin, -ctx.halfWidthM + 2);
  const uSafeMax = Math.min(uEnd - uMargin, ctx.halfWidthM - 2);
  const sSafeMin = sStart + sMargin;
  const sSafeMax = sEnd - sMargin;

  const refined: RefinedCandidate[] = [];
  const dedupSq = 120 * 120;
  const canGatherSectorCarve =
    customGen === null &&
    !needsFineLattice(ctx) &&
    sStart >= 0 &&
    sEnd <= C &&
    lenS <= MAX_SECTOR_CARVE_SPAN_M &&
    lenU <= MAX_SECTOR_CARVE_SPAN_M;
  let sectorCarveGathered = false;
  const ensureSectorCarve = (): CarveSet | null => {
    if (!canGatherSectorCarve) return null;
    if (!sectorCarveGathered) {
      gatherRegion(
        ctx,
        (sStart + sEnd) * 0.5,
        lenS * 0.5 + SECTOR_CARVE_PAD_M,
        Math.max(-ctx.halfWidthM, uStart - SECTOR_CARVE_PAD_M),
        Math.min(ctx.halfWidthM, uEnd + SECTOR_CARVE_PAD_M),
        sectorCarveSet,
      );
      sectorCarveGathered = true;
    }
    return sectorCarveSet;
  };

  const addCandidate = (cand: CoarseCandidate, radiusOverrideM?: number): void => {
    let targetS = cand.absS;
    let targetU = cand.u;

    // For coastal shore candidates on coarse lattices (up to ~100 km/cell on great rings),
    // bisect between the dry cell and its lowest submerged neighbour onto the real shoreline
    // before snapping to dry standable ground so the landmark sits right on the coast/headland.
    if (cand.targetKind === 'shore' && cand.wetS !== undefined && cand.wetU !== undefined) {
      let dryS = targetS;
      let dryU = targetU;
      let wetS = cand.wetS;
      let wetU = cand.wetU;
      for (let step = 0; step < 10; step++) {
        const midS = (dryS + wetS) * 0.5;
        const midU = (dryU + wetU) * 0.5;
        const midH = baseHeightAtAbs(ctx, midS, midU, refineOctaves);
        if (midH > ctx.waterLevelM + 1.5) {
          dryS = midS;
          dryU = midU;
        } else {
          wetS = midS;
          wetU = midU;
        }
      }
      targetS = clamp(dryS, sSafeMin, sSafeMax);
      targetU = clamp(dryU, uSafeMin, uSafeMax);
    }

    const regionSet = ensureSectorCarve();
    const snapR =
      radiusOverrideM ?? (cand.targetKind === 'shore' ? Math.min(snapRadius, 120) : snapRadius);
    let probe =
      regionSet !== null
        ? snapToStandableNearInSet(
            ctx,
            regionSet,
            targetS,
            targetU,
            sSafeMin,
            sSafeMax,
            uSafeMin,
            uSafeMax,
            snapR,
          )
        : snapToStandableNear(ctx, targetS, targetU, sSafeMin, sSafeMax, uSafeMin, uSafeMax, snapR);
    if (!probe) return;

    // Tiny hill-climb for peaks so landmark lands cleanly near a standable crest.
    if (cand.targetKind === 'peak') {
      const climbR = Math.min(stepS, stepU) * 0.12;
      for (let d = 0; d < 4; d++) {
        const ds = d === 0 ? climbR : d === 1 ? -climbR : 0;
        const du = d === 2 ? climbR : d === 3 ? -climbR : 0;
        const cs = clamp(probe.absS + ds, sSafeMin, sSafeMax);
        const cu = clamp(probe.pos.u + du, uSafeMin, uSafeMax);
        if (baseHeightAtAbs(ctx, cs, cu, 10) <= probe.pos.h) continue;
        const up =
          regionSet !== null
            ? probeStandableInSet(ctx, regionSet, cs, cu)
            : probeStandableAbs(ctx, cs, cu);
        if (up && up.pos.h > probe.pos.h) {
          probe = up;
        }
      }
    }

    // Deduplicate against already-refined landmarks inside the same sector.
    for (let rIdx = 0; rIdx < refined.length; rIdx++) {
      const ex = refined[rIdx] as RefinedCandidate;
      const ds = shortestDeltaS(ex.probe.absS, probe.absS, C);
      const du = ex.probe.pos.u - probe.pos.u;
      if (ds * ds + du * du < dedupSq) return;
    }

    const ps = probe.absS;
    const pu = probe.pos.u;
    evalStencilHeightsInto(ctx, ps, pu, refineSpan, refineOctaves, sectorStencilScratch);
    const hE = sectorStencilScratch[0] as number;
    const hW = sectorStencilScratch[1] as number;
    const hN = sectorStencilScratch[2] as number;
    const hS = sectorStencilScratch[3] as number;
    const hNE = sectorStencilScratch[4] as number;
    const hNW = sectorStencilScratch[5] as number;
    const hSE = sectorStencilScratch[6] as number;
    const hSW = sectorStencilScratch[7] as number;

    const analysis = analyseStencil(
      ctx,
      probe,
      hE,
      hW,
      hN,
      hS,
      hNE,
      hNW,
      hSE,
      hSW,
      refineSpan,
      Math.max(45, refineSpan * 0.25),
      true,
    );

    // Keep strong canyon/basin/ridge/shore candidate classification when geometry supports it cleanly.
    let finalKind = analysis.kind;
    let baseScore = analysis.baseScore;
    if (cand.targetKind === 'shore') {
      let wetCount = 0;
      const stencilLimit = ctx.waterLevelM + 2;
      for (let ni = 0; ni < 8; ni++) {
        if ((sectorStencilScratch[ni] as number) <= stencilLimit) wetCount++;
      }
      const adjSpan = clamp(refineSpan * 0.4, 32, 160);
      const nearWaterM =
        wetCount > 0
          ? ctx.waterLevelM
          : regionSet !== null
            ? probeAdjacentWaterInSet(ctx, regionSet, ps, pu, adjSpan)
            : probeAdjacentWaterM(ctx, ps, pu, adjSpan);
      if (
        (wetCount > 0 && probe.pos.h <= ctx.waterLevelM + shoreMaxHeightM) ||
        Number.isFinite(nearWaterM)
      ) {
        finalKind = 'shore';
        const waterSurf = Number.isFinite(nearWaterM) ? nearWaterM : ctx.waterLevelM;
        baseScore = scoreShoreFeature(
          ctx,
          probe,
          analysis.reliefM,
          analysis.vistaScore,
          Math.max(1, wetCount),
          waterSurf,
        );
      }
    } else if (cand.targetKind === 'vista' && analysis.vistaScore >= 0.45) {
      finalKind = 'vista';
    } else if (
      cand.targetKind === 'canyon' &&
      (analysis.kind === 'canyon' || analysis.kind === 'basin')
    ) {
      finalKind = 'canyon';
    } else if (cand.targetKind === 'basin' && analysis.kind === 'basin') {
      finalKind = 'basin';
    } else if (
      cand.targetKind === 'ridge' &&
      (analysis.kind === 'ridge' || analysis.kind === 'peak')
    ) {
      finalKind = 'ridge';
    }

    refined.push({
      targetKind: cand.targetKind,
      kind: finalKind,
      probe,
      baseScore,
      vistaScore: analysis.vistaScore,
      prominenceM: analysis.prominenceM,
      reliefM: analysis.reliefM,
    });
  };

  try {
    for (let cIdx = 0; cIdx < pool.length; cIdx++) {
      addCandidate(pool[cIdx] as CoarseCandidate);
    }

    // Deterministic waterfall discovery: steep wet river drops from water carving + flowing rim cascades.
    // Non-default pluggable generators bypass ring-v1 river-carve networks.
    const wfCandidates: WaterfallCandidate[] = [];
    if (customGen === null && !needsFineLattice(ctx)) {
      const provIds: number[] = [];
      const sampleFracs = [
        [0.5, 0.5],
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ] as const;
      for (let pIdx = 0; pIdx < sampleFracs.length; pIdx++) {
        const pair = sampleFracs[pIdx] as readonly [number, number];
        const sp = makeNormPos(ctx, sStart + lenS * pair[0], uStart + lenU * pair[1], 0);
        const pid = provinceIdAt(ctx, sp.ts0, sp.s, sp.u);
        if (!provIds.includes(pid)) provIds.push(pid);
      }
      provIds.sort((a, b) => a - b);
      for (let pIdx = 0; pIdx < provIds.length; pIdx++) {
        const pc = provinceCarve(ctx, provIds[pIdx] as number);
        collectBlockWaterfalls(pc, C, sStart, sEnd, uStart, uEnd, wfCandidates);
      }
    } else if (customGen === null && steepCells.length > 0) {
      const seenBlocks: ProvinceCarve[] = [];
      for (let sIdx = 0; sIdx < steepCells.length; sIdx++) {
        const pt = steepCells[sIdx] as CoarseCandidate;
        const block = fineCarveBlockAt(ctx, pt.absS, pt.u);
        if (block && !seenBlocks.includes(block)) {
          seenBlocks.push(block);
          collectBlockWaterfalls(block, C, sStart, sEnd, uStart, uEnd, wfCandidates);
        }
      }
    }

    // Flowing rim cascades (`node.cascade === 1`) when the sector borders either rim wall.
    const rimTouchM = 4096;
    const rimSides: (-1 | 1)[] = [];
    if (customGen === null) {
      if (uStart <= -ctx.halfWidthM + rimTouchM) rimSides.push(-1);
      if (uEnd >= ctx.halfWidthM - rimTouchM) rimSides.push(1);
    }
    if (rimSides.length > 0) {
      const uS = unitS(ctx);
      const rimProvIds: number[] = [];
      for (let rIdx = 0; rIdx < rimSides.length; rIdx++) {
        const side = rimSides[rIdx] as -1 | 1;
        const rimU = side * Math.max(0, ctx.halfWidthM - 50);
        for (const frac of [0.2, 0.5, 0.8]) {
          const sp = makeNormPos(ctx, sStart + lenS * frac, rimU, 0);
          const pid = provinceIdAt(ctx, sp.ts0, sp.s, sp.u);
          if (!rimProvIds.includes(pid)) rimProvIds.push(pid);
        }
      }
      rimProvIds.sort((a, b) => a - b);
      for (let pIdx = 0; pIdx < rimProvIds.length; pIdx++) {
        const node = provinceNode(ctx, rimProvIds[pIdx] as number);
        if (node.cascade !== 1 || !rimSides.includes(node.cascadeSide as -1 | 1)) continue;
        const absS = floorMod(node.x * uS, C);
        if (absS < sStart || absS >= sEnd) continue;
        const insetU = node.cascadeSide * (ctx.halfWidthM - Math.min(240, lenU * 0.15));
        if (insetU < uStart || insetU > uEnd) continue;
        wfCandidates.push({
          absS,
          u: insetU,
          dropM: node.cascadeDropM,
          dischargeM3s: node.cascadeQ,
          halfWidthM: 60,
          rimCascade: true,
        });
      }
    }

    if (wfCandidates.length > 0) {
      wfCandidates.sort((a, b) => {
        const ma = a.dropM * (1 + a.dischargeM3s * 0.05) + (a.rimCascade ? 5000 : 0);
        const mb = b.dropM * (1 + b.dischargeM3s * 0.05) + (b.rimCascade ? 5000 : 0);
        if (mb !== ma) return mb - ma;
        if (a.absS !== b.absS) return a.absS - b.absS;
        return a.u - b.u;
      });
      const keptWaterfalls: WaterfallCandidate[] = [];
      for (let wIdx = 0; wIdx < wfCandidates.length && keptWaterfalls.length < 3; wIdx++) {
        const wf = wfCandidates[wIdx] as WaterfallCandidate;
        let tooClose = false;
        for (let kIdx = 0; kIdx < keptWaterfalls.length; kIdx++) {
          const ex = keptWaterfalls[kIdx] as WaterfallCandidate;
          const ds = shortestDeltaS(ex.absS, wf.absS, C);
          const du = ex.u - wf.u;
          if (ds * ds + du * du < minSepSq) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) keptWaterfalls.push(wf);
      }

      const wfRegionSet = ensureSectorCarve();
      for (let wIdx = 0; wIdx < keptWaterfalls.length; wIdx++) {
        const wf = keptWaterfalls[wIdx] as WaterfallCandidate;
        const snapR = clamp(Math.max(48, wf.halfWidthM * 3), 48, 320);
        let probe =
          wfRegionSet !== null
            ? snapToStandableNearInSet(
                ctx,
                wfRegionSet,
                wf.absS,
                wf.u,
                sSafeMin,
                sSafeMax,
                uSafeMin,
                uSafeMax,
                snapR,
              )
            : snapToStandableNear(
                ctx,
                wf.absS,
                wf.u,
                sSafeMin,
                sSafeMax,
                uSafeMin,
                uSafeMax,
                snapR,
              );
        if (!probe && wf.rimCascade) {
          // Rim spill slopes near the wall can exceed walkable pitch; step inward toward a safe overlook ledge.
          const inwardDir = wf.u >= 0 ? -1 : 1;
          for (const extraIn of [240, 600, 1200]) {
            const nu = clamp(wf.u + inwardDir * extraIn, uSafeMin, uSafeMax);
            probe =
              wfRegionSet !== null
                ? snapToStandableNearInSet(
                    ctx,
                    wfRegionSet,
                    wf.absS,
                    nu,
                    sSafeMin,
                    sSafeMax,
                    uSafeMin,
                    uSafeMax,
                    240,
                  )
                : snapToStandableNear(
                    ctx,
                    wf.absS,
                    nu,
                    sSafeMin,
                    sSafeMax,
                    uSafeMin,
                    uSafeMax,
                    240,
                  );
            if (probe) break;
          }
        }
        if (!probe) continue;
        let duplicate = false;
        for (let rIdx = 0; rIdx < refined.length; rIdx++) {
          const ex = refined[rIdx] as RefinedCandidate;
          const ds = shortestDeltaS(ex.probe.absS, probe.absS, C);
          const du = ex.probe.pos.u - probe.pos.u;
          if (ds * ds + du * du < dedupSq) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) continue;
        const vistaScore = evalVistaEye17(ctx, probe.absS, probe.pos.u, probe.pos.h, true);
        refined.push({
          targetKind: 'waterfall',
          kind: 'waterfall',
          probe,
          baseScore: scoreWaterfallFeature(wf.dropM, wf.dischargeM3s, vistaScore, wf.rimCascade),
          vistaScore,
          prominenceM: wf.dropM,
          reliefM: wf.dropM,
        });
      }
    }

    // Fallback for ocean-dominated or cliff-heavy sectors where initial picks missed dry ledges.
    if (refined.length < 3) {
      const dryGrid: Array<{ absS: number; u: number; h: number }> = [];
      for (let iy = 0; iy < ny; iy++) {
        const rowOff = iy * nx;
        const u = ys[iy] as number;
        for (let ix = 0; ix < nx; ix++) {
          const ax = xs[ix] as number;
          if (optionBBands > 0 && isFeatureInOneillOptionBWindow(ctx.spec, ax)) continue;
          const h = heights[rowOff + ix] as number;
          if (h > -10) {
            dryGrid.push({ absS: ax, u, h });
          }
        }
      }
      dryGrid.sort((a, b) => b.h - a.h);
      const fallbackSnap = clamp(Math.min(stepS, stepU) * 0.65, 64, 1500);
      for (let k = 0; k < dryGrid.length && k < 16 && refined.length < 6; k++) {
        const pt = dryGrid[k] as { absS: number; u: number; h: number };
        addCandidate({ targetKind: 'vista', absS: pt.absS, u: pt.u, metric: pt.h }, fallbackSnap);
      }
      for (let k = 0; k < 8 && refined.length < 4; k++) {
        const fS = sStart + ((k + 0.5) / 8) * lenS;
        const uEdge =
          (k & 1) === 0 ? uEnd - Math.min(lenU * 0.08, 1200) : uStart + Math.min(lenU * 0.08, 1200);
        addCandidate(
          { targetKind: 'vista', absS: fS, u: clamp(uEdge, uSafeMin, uSafeMax), metric: 1 },
          fallbackSnap,
        );
      }
    }
  } finally {
    if (sectorCarveGathered) clearCarveSet(sectorCarveSet);
  }

  // Apply sector-local rarity boost so top landforms represent diverse kinds present in this sector.
  const kindCounts = new Map<FeatureKind, number>();
  for (const r of refined) {
    kindCounts.set(r.kind, (kindCounts.get(r.kind) ?? 0) + 1);
  }
  const totalRefined = Math.max(1, refined.length);
  const featSeed = seed32(deriveSeed(ctx.spec.seed, 'features', 'sector'));

  const scored = refined.map((r) => {
    const share = (kindCounts.get(r.kind) ?? 1) / totalRefined;
    const rarityBoost = 0.08 * (1 - share);
    const score = clamp(r.baseScore + rarityBoost, 0, 1);
    const sizeM = Math.round(clamp(55 + score * 95 + Math.min(35, r.prominenceM * 0.12), 45, 180));
    const cellX = Math.floor(r.probe.absS / 128);
    const cellY = Math.floor(r.probe.pos.u / 128);
    const nameSeed = computeNameSeed(featSeed, cellX, cellY, FEATURE_KIND_IDS[r.kind]);
    return { r, score, sizeM, nameSeed };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ka = FEATURE_KIND_IDS[a.r.kind];
    const kb = FEATURE_KIND_IDS[b.r.kind];
    if (ka !== kb) return ka - kb;
    if (a.r.probe.absS !== b.r.probe.absS) return a.r.probe.absS - b.r.probe.absS;
    return a.r.probe.pos.u - b.r.probe.pos.u;
  });

  const kept = scored.slice(0, MAX_SECTOR_FEATURES);
  const features: Feature[] = kept.map((item, idx) => ({
    id: idx + 1,
    kind: item.r.kind,
    pos: makeNormPos(ctx, item.r.probe.absS, item.r.probe.pos.u, item.r.probe.pos.h),
    score: item.score,
    sizeM: item.sizeM,
    nameSeed: item.nameSeed,
  }));

  const out: SectorFeatures = {
    ringKey: ctx.ringKey,
    i: floorMod(bounds.i, Math.ceil(C / bounds.sectorSizeM)),
    j: bounds.j,
    features,
  };

  if (cache.size >= SECTOR_CACHE_LIMIT) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(cacheKey, out);
  return out;
}
