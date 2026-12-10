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
import { type ProvinceCarve, provinceCarve } from '../water/carve/prepare.ts';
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
  getGeneratorFeatureProfile,
  isFeatureInOneillOptionBWindow,
  resolveFeatureOptionBBandPairs,
} from './profiles.ts';
import { fillSectorBaseHeightsWasm } from './wasm/runtime.ts';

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
  /** For `'shore'` candidates: coordinates of the lowest adjacent submerged coarse cell for waterline bisection. */
  readonly wetS?: number;
  readonly wetU?: number;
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
const sectorStencilScratch = new Float64Array(8);

// Per-RingContext cache storing immutable SectorFeatures (never reads neighbouring sectors).
const sectorFeatureCache = new WeakMap<RingContext, Map<string, SectorFeatures>>();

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

function insertDiverse(
  buckets: Map<FeatureKind, CoarseCandidate[]>,
  cand: CoarseCandidate,
  capPerKind: number,
  minSepSq: number,
  circumferenceM: number,
): void {
  if (!Number.isFinite(cand.metric)) return;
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

  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);
  const featureProfile = getGeneratorFeatureProfile(ctx.spec.generator);
  const shoreMaxHeightM = featureProfile ? featureProfile.shoreMaxHeightM : 240;

  if (customGen !== null) {
    for (let iy = 0; iy < ny; iy++) {
      const u = ys[iy] as number;
      const rowOff = iy * nx;
      for (let ix = 0; ix < nx; ix++) {
        const nPos = makeNormPos(ctx, xs[ix] as number, u, 0);
        heights[rowOff + ix] = customGen.heightAt(ctx, nPos.ts0, nPos.s, nPos.u);
      }
    }
  } else if (!fillSectorBaseHeightsWasm(ctx, xs, ys, nx, ny, coarseOctaves, heights)) {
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

  const minSepM = Math.max(250, Math.min(lenS, lenU) * 0.045);
  const minSepSq = minSepM * minSepM;
  const buckets = new Map<FeatureKind, CoarseCandidate[]>([
    ['peak', []],
    ['ridge', []],
    ['canyon', []],
    ['basin', []],
    ['vista', []],
    ['shore', []],
  ]);
  const steepCells: CoarseCandidate[] = [];
  const steepBucket = new Map<FeatureKind, CoarseCandidate[]>([['waterfall', steepCells]]);

  const capPerKind = 4;
  for (let iy = 1; iy < ny - 1; iy++) {
    const rowOff = iy * nx;
    const u = ys[iy] as number;
    for (let ix = 1; ix < nx - 1; ix++) {
      if (optionBBands > 0 && isFeatureInOneillOptionBWindow(ctx.spec, xs[ix] as number)) continue;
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

      // Shore: coastal headland, cliff, or beach bordering submerged seabed on the coarse grid.
      if (h0 > ctx.waterLevelM - 8 && minNeigh <= ctx.waterLevelM) {
        const wl = ctx.waterLevelM;
        const xE = xs[ix + 1] as number;
        const xW = xs[ix - 1] as number;
        const yN = ys[iy + 1] as number;
        const yS = ys[iy - 1] as number;
        let wetCount = 0;
        let wetH = Number.POSITIVE_INFINITY;
        let wetS = absS;
        let wetU = u;
        if (hE <= wl) {
          wetCount++;
          if (hE < wetH) {
            wetH = hE;
            wetS = xE;
            wetU = u;
          }
        }
        if (hW <= wl) {
          wetCount++;
          if (hW < wetH) {
            wetH = hW;
            wetS = xW;
            wetU = u;
          }
        }
        if (hN <= wl) {
          wetCount++;
          if (hN < wetH) {
            wetH = hN;
            wetS = absS;
            wetU = yN;
          }
        }
        if (hS <= wl) {
          wetCount++;
          if (hS < wetH) {
            wetH = hS;
            wetS = absS;
            wetU = yS;
          }
        }
        if (hNE <= wl) {
          wetCount++;
          if (hNE < wetH) {
            wetH = hNE;
            wetS = xE;
            wetU = yN;
          }
        }
        if (hNW <= wl) {
          wetCount++;
          if (hNW < wetH) {
            wetH = hNW;
            wetS = xW;
            wetU = yN;
          }
        }
        if (hSE <= wl) {
          wetCount++;
          if (hSE < wetH) {
            wetH = hSE;
            wetS = xE;
            wetU = yS;
          }
        }
        if (hSW <= wl) {
          wetCount++;
          if (hSW < wetH) {
            wetH = hSW;
            wetS = xW;
            wetU = yS;
          }
        }
        const headlandRelief = Math.min(220, Math.max(0, h0 - wl));
        const shoreMetric =
          wetCount * 18 + headlandRelief * 0.65 + Math.max(0, h0 - minNeigh) * 0.25;
        insertDiverse(
          buckets,
          { targetKind: 'shore', absS, u, metric: shoreMetric, wetS, wetU },
          capPerKind,
          minSepSq,
          C,
        );
      }

      // Track top 3 steep elevated dry slopes for fine-lattice waterfall discovery on large rings.
      if (h0 > ctx.waterLevelM + 20) {
        const slopeDrop = Math.max(Math.abs(hE - hW), Math.abs(hN - hS));
        if (slopeDrop > 45) {
          insertDiverse(
            steepBucket,
            { targetKind: 'waterfall', absS, u, metric: slopeDrop + h0 * 0.15 },
            3,
            minSepSq,
            C,
          );
        }
      }
    }
  }

  // Gather candidate pool cleanly in canonical kind order.
  const pool: CoarseCandidate[] = [];
  for (const kind of ['peak', 'ridge', 'canyon', 'basin', 'vista', 'shore'] as const) {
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

    let probe = snapToStandableNear(
      ctx,
      targetS,
      targetU,
      sSafeMin,
      sSafeMax,
      uSafeMin,
      uSafeMax,
      radiusOverrideM ?? (cand.targetKind === 'shore' ? Math.min(snapRadius, 120) : snapRadius),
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
      const stencilNeigh = [hE, hW, hN, hS, hNE, hNW, hSE, hSW];
      let wetCount = 0;
      for (let ni = 0; ni < 8; ni++) {
        if ((stencilNeigh[ni] as number) <= ctx.waterLevelM + 2) wetCount++;
      }
      const nearWaterM =
        wetCount > 0
          ? ctx.waterLevelM
          : probeAdjacentWaterM(ctx, ps, pu, clamp(refineSpan * 0.4, 32, 160));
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

    for (let wIdx = 0; wIdx < keptWaterfalls.length; wIdx++) {
      const wf = keptWaterfalls[wIdx] as WaterfallCandidate;
      const snapR = clamp(Math.max(48, wf.halfWidthM * 3), 48, 320);
      let probe = snapToStandableNear(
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
          probe = snapToStandableNear(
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
