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
import { evalBaseHeightNormalised } from '../terrain/layers.ts';
import {
  analyseStencil,
  baseHeightAtAbs,
  computeNameSeed,
  makeNormPos,
  probeStandableAbs,
  type StandableProbe,
  shortestDeltaS,
  snapToStandableNear,
} from './probe.ts';

export interface SectorBounds {
  readonly i: number;
  readonly j: number;
  readonly sectorSizeM: number;
  readonly sStart: number;
  readonly sEnd: number;
  readonly uStart: number;
  readonly uEnd: number;
}

interface CoarseCandidate {
  readonly targetKind: FeatureKind;
  readonly absS: number;
  readonly u: number;
  readonly metric: number;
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

// Per-RingContext cache storing immutable SectorFeatures (never reads neighbouring sectors).
const sectorFeatureCache = new WeakMap<RingContext, Map<string, SectorFeatures>>();

/** Compute deterministic bounds of sector `(i, j)` matching `docs/decisions/2026-12-08-sector-grid-geometry.md`. */
export function sectorBoundsFor(spec: RingSpec, i: number, j: number): SectorBounds {
  const S = sectorSizeM(spec);
  const countS = Math.ceil(spec.circumferenceM / S);
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j) || i < 0 || i >= countS) {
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

function insertDiverse(
  buckets: Map<FeatureKind, CoarseCandidate[]>,
  cand: CoarseCandidate,
  capPerKind: number,
  minSepSq: number,
  circumferenceM: number,
): void {
  const list = buckets.get(cand.targetKind);
  if (!list) return;

  for (let k = 0; k < list.length; k++) {
    const existing = list[k] as CoarseCandidate;
    const ds = shortestDeltaS(existing.absS, cand.absS, circumferenceM);
    const du = cand.u - existing.u;
    if (ds * ds + du * du < minSepSq) {
      if (cand.metric > existing.metric) {
        list[k] = cand;
        list.sort((a, b) => b.metric - a.metric);
      }
      return;
    }
  }

  if (list.length < capPerKind) {
    list.push(cand);
    list.sort((a, b) => b.metric - a.metric);
  } else if (cand.metric > (list[list.length - 1] as CoarseCandidate).metric) {
    list[list.length - 1] = cand;
    list.sort((a, b) => b.metric - a.metric);
  }
}

function getCache(ctx: RingContext): Map<string, SectorFeatures> {
  let cache = sectorFeatureCache.get(ctx);
  if (!cache) {
    cache = new Map();
    sectorFeatureCache.set(ctx, cache);
  }
  return cache;
}

/**
 * Compute and rank the notable sector-scale landforms of sector `(i, j)`.
 * Completely deterministic and independent of any neighbouring sector evaluation.
 */
export function sectorFeatures(ctx: RingContext, i: number, j: number): SectorFeatures {
  const bounds = sectorBoundsFor(ctx.spec, i, j);
  const cache = getCache(ctx);
  const cacheKey = `${bounds.i}/${bounds.j}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const { sStart, sEnd, uStart, uEnd } = bounds;
  const lenS = sEnd - sStart;
  const lenU = uEnd - uStart;
  const { nx, ny, stepS, stepU, coarseOctaves } = sectorLatticeLayout(lenS, lenU);
  const C = ctx.spec.circumferenceM;

  // Sample coarse height lattice covering the interior of sector (i, j).
  const heights = new Float64Array(nx * ny);
  const xs = new Float64Array(nx);
  const ys = new Float64Array(ny);
  for (let ix = 0; ix < nx; ix++) {
    xs[ix] = sStart + (ix + 0.5) * stepS;
  }
  const rimPad = Math.min(4, ctx.halfWidthM * 0.5);
  for (let iy = 0; iy < ny; iy++) {
    ys[iy] = clamp(uStart + (iy + 0.5) * stepU, -ctx.halfWidthM + rimPad, ctx.halfWidthM - rimPad);
  }

  for (let iy = 0; iy < ny; iy++) {
    const u = ys[iy] as number;
    const rowOff = iy * nx;
    for (let ix = 0; ix < nx; ix++) {
      const nPos = makeNormPos(ctx, xs[ix] as number, u, 0);
      heights[rowOff + ix] = evalBaseHeightNormalised(ctx, nPos.ts0, nPos.s, nPos.u, coarseOctaves);
    }
  }

  const minSepM = Math.max(250, Math.min(lenS, lenU) * 0.045);
  const minSepSq = minSepM * minSepM;
  const buckets = new Map<FeatureKind, CoarseCandidate[]>([
    ['peak', []],
    ['ridge', []],
    ['canyon', []],
    ['basin', []],
    ['vista', []],
  ]);

  const capPerKind = 4;
  for (let iy = 1; iy < ny - 1; iy++) {
    const rowOff = iy * nx;
    const u = ys[iy] as number;
    for (let ix = 1; ix < nx - 1; ix++) {
      const h0 = heights[rowOff + ix] as number;
      if (h0 <= ctx.waterLevelM - 45) continue;

      const hE = heights[rowOff + ix + 1] as number;
      const hW = heights[rowOff + ix - 1] as number;
      const hN = heights[rowOff + nx + ix] as number;
      const hS = heights[rowOff - nx + ix] as number;
      const hNE = heights[rowOff + nx + ix + 1] as number;
      const hNW = heights[rowOff + nx + ix - 1] as number;
      const hSE = heights[rowOff - nx + ix + 1] as number;
      const hSW = heights[rowOff - nx + ix - 1] as number;

      const absS = xs[ix] as number;
      const hMean = (hE + hW + hN + hS) * 0.25;
      const wallMax = Math.max(hE, hW, hN, hS, hNE, hNW, hSE, hSW);
      const minNeigh = Math.min(hE, hW, hN, hS, hNE, hNW, hSE, hSW);

      const kS = hE - 2 * h0 + hW;
      const kU = hN - 2 * h0 + hS;
      const kSU = 0.25 * (hNE - hNW - hSE + hSW);
      const trace = kS + kU;
      const diff = kS - kU;
      const disc = Math.sqrt(diff * diff + 4 * kSU * kSU);
      const lamMin = 0.5 * (trace - disc);
      const lamMax = 0.5 * (trace + disc);

      // Peak: high local maximum on land.
      if (h0 > -5 && h0 >= Math.max(hE, hW, hN, hS)) {
        const prom = h0 - minNeigh;
        insertDiverse(
          buckets,
          { targetKind: 'peak', absS, u, metric: h0 * 0.35 + prom * 1.4 },
          capPerKind,
          minSepSq,
          C,
        );
      }

      // Ridge: elongated spine with strong negative cross-curvature.
      if (h0 > -10 && lamMin < 0 && Math.abs(lamMax) <= Math.abs(lamMin) * 0.65) {
        const ridgeMetric = (h0 - hMean) * 0.8 + -lamMin * 0.45 + Math.max(0, h0) * 0.08;
        insertDiverse(
          buckets,
          { targetKind: 'ridge', absS, u, metric: ridgeMetric },
          capPerKind,
          minSepSq,
          C,
        );
      }

      // Canyon: deep trough bounded by tall walls across one axis while floor stays dry/near-dry.
      const axisPairS = Math.min(hE, hW) - h0;
      const axisPairU = Math.min(hN, hS) - h0;
      const gorgeDrop = Math.max(axisPairS, axisPairU);
      if (h0 > -25 && lamMax > 0 && gorgeDrop > 4) {
        const canyonMetric = gorgeDrop * 1.3 + (wallMax - h0) * 0.4 + lamMax * 0.25;
        insertDiverse(
          buckets,
          { targetKind: 'canyon', absS, u, metric: canyonMetric },
          capPerKind,
          minSepSq,
          C,
        );
      }

      // Basin: depressed dry bowl below surrounding average elevation.
      if (h0 > -15 && h0 <= Math.min(hE, hW, hN, hS) + 12 && hMean - h0 > 4) {
        const basinMetric = (hMean - h0) * 1.25 + Math.max(0, lamMin) * 0.3;
        insertDiverse(
          buckets,
          { targetKind: 'basin', absS, u, metric: basinMetric },
          capPerKind,
          minSepSq,
          C,
        );
      }

      // Vista: elevated overlook above lower ground nearby.
      if (h0 > 5 && h0 - minNeigh > 8) {
        const vistaMetric = (h0 - minNeigh) * 0.9 + Math.max(0, h0 - hMean) * 0.5;
        insertDiverse(
          buckets,
          { targetKind: 'vista', absS, u, metric: vistaMetric },
          capPerKind,
          minSepSq,
          C,
        );
      }
    }
  }

  // Gather candidate pool cleanly in canonical kind order.
  const pool: CoarseCandidate[] = [];
  for (const kind of ['peak', 'ridge', 'canyon', 'basin', 'vista'] as const) {
    const arr = buckets.get(kind) ?? [];
    for (const c of arr) pool.push(c);
  }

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

  const addCandidate = (cand: CoarseCandidate, radiusOverrideM?: number): void => {
    let probe = snapToStandableNear(
      ctx,
      cand.absS,
      cand.u,
      sSafeMin,
      sSafeMax,
      uSafeMin,
      uSafeMax,
      radiusOverrideM ?? snapRadius,
    );
    if (!probe) return;

    // Tiny hill-climb for peaks so landmark lands cleanly near a standable crest.
    if (cand.targetKind === 'peak') {
      const climbR = Math.min(stepS, stepU) * 0.12;
      const offsets = [
        [climbR, 0],
        [-climbR, 0],
        [0, climbR],
        [0, -climbR],
      ];
      for (const [ds, du] of offsets) {
        const cs = clamp(probe.absS + (ds as number), sSafeMin, sSafeMax);
        const cu = clamp(probe.pos.u + (du as number), uSafeMin, uSafeMax);
        if (baseHeightAtAbs(ctx, cs, cu, 10) <= probe.pos.h) continue;
        const up = probeStandableAbs(ctx, cs, cu);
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
    const hE = baseHeightAtAbs(ctx, ps + refineSpan, pu, refineOctaves);
    const hW = baseHeightAtAbs(ctx, ps - refineSpan, pu, refineOctaves);
    const hN = baseHeightAtAbs(ctx, ps, pu + refineSpan, refineOctaves);
    const hS = baseHeightAtAbs(ctx, ps, pu - refineSpan, refineOctaves);
    const hNE = baseHeightAtAbs(ctx, ps + refineSpan, pu + refineSpan, refineOctaves);
    const hNW = baseHeightAtAbs(ctx, ps - refineSpan, pu + refineSpan, refineOctaves);
    const hSE = baseHeightAtAbs(ctx, ps + refineSpan, pu - refineSpan, refineOctaves);
    const hSW = baseHeightAtAbs(ctx, ps - refineSpan, pu - refineSpan, refineOctaves);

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

    // Keep strong canyon/basin/ridge candidate classification when geometry supports it cleanly.
    let finalKind = analysis.kind;
    if (cand.targetKind === 'vista' && analysis.vistaScore >= 0.45) {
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
      baseScore: analysis.baseScore,
      vistaScore: analysis.vistaScore,
      prominenceM: analysis.prominenceM,
      reliefM: analysis.reliefM,
    });
  };

  for (let cIdx = 0; cIdx < pool.length; cIdx++) {
    addCandidate(pool[cIdx] as CoarseCandidate);
  }

  // Fallback for ocean-dominated or cliff-heavy sectors where initial picks missed dry ledges.
  if (refined.length < 3) {
    const dryGrid: Array<{ absS: number; u: number; h: number }> = [];
    for (let iy = 0; iy < ny; iy++) {
      const rowOff = iy * nx;
      const u = ys[iy] as number;
      for (let ix = 0; ix < nx; ix++) {
        const h = heights[rowOff + ix] as number;
        if (h > -10) {
          dryGrid.push({ absS: xs[ix] as number, u, h });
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
