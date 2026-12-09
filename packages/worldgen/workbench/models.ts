// Pure sampler and controller helpers backing `packages/worldgen/workbench/models.html`
// (#1133 `modelSitesFor` settlement belts, stations, and ruins inspector).
import {
  type Condition,
  floorMod,
  type ModelKind,
  type ModelSite,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { dcos, dhypot, dsin } from '@arcward/detmath';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  baseHeightAt,
  clusterChanceAt,
  MODEL_SITE_BELT_CELL_M,
  MODEL_SITE_CELL_M,
  MODEL_SITE_RULES,
  modelSitesFor,
  type RingContext,
  ringContext,
  settlementBeltAt,
} from '../src/index.ts';

export const MODEL_WORKBENCH_CLASSES = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;
export type ModelWorkbenchClass = (typeof MODEL_WORKBENCH_CLASSES)[number];

export const MODEL_WORKBENCH_CONDITIONS = [
  'pristine',
  'weathered',
  'failing',
  'wrecked',
] as const satisfies readonly Condition[];

export interface ModelCellSummary {
  readonly cs: number;
  readonly cu: number;
  readonly midS_m: number;
  readonly midU_m: number;
  readonly belt: number;
  readonly clusterChance: number;
  readonly siteCount: number;
}

export interface ModelSiteRow {
  readonly cs: number;
  readonly cu: number;
  readonly sAbsM: number;
  readonly uM: number;
  readonly site: ModelSite;
  readonly dirS: number;
  readonly dirU: number;
}

export interface ModelSectorSample {
  readonly spec: RingSpec;
  readonly ctx: RingContext;
  readonly sMinM: number;
  readonly sMaxM: number;
  readonly uMinM: number;
  readonly uMaxM: number;
  readonly spanCells: number;
  readonly cells: readonly ModelCellSummary[];
  readonly sites: readonly ModelSiteRow[];
  readonly countsByKind: Readonly<Record<string, number>>;
  readonly coarseCols: number;
  readonly coarseRows: number;
  readonly coarseHeightsM: Float32Array;
  readonly seaLevelM: number;
  readonly beltSamples: Float32Array;
  readonly maxBelt: number;
  readonly totalClusters: number;
}

const DEFAULT_CLASS: ModelWorkbenchClass = 'small';

export function resolveModelRingSpec(
  ringName: string,
  ringClass: ModelWorkbenchClass,
  conditionOverride?: Condition | null,
): { readonly spec: RingSpec; readonly ctx: RingContext } {
  const safeName = ringName.trim() || 'pale-span';
  const preset = presets[ringClass] ?? presets[DEFAULT_CLASS];
  const baseSpec = ringSpecFromName(safeName, preset).spec;
  const spec: RingSpec = conditionOverride
    ? { ...baseSpec, condition: conditionOverride }
    : baseSpec;
  return { spec, ctx: ringContext(spec) };
}

/**
 * Samples settlement belt density, per-cell cluster probabilities, terrain elevation backdrop,
 * and placed `ModelSite` items across a `[spanCells x spanU]` region of `2,048 m` cells.
 */
export function sampleModelSector(
  ctx: RingContext,
  opts: {
    readonly centerS_m: number;
    readonly centerU_m?: number;
    readonly spanCells?: number;
    readonly gridRes?: number;
  },
): ModelSectorSample {
  const spec = ctx.spec;
  const spanCells = Math.max(1, Math.min(12, Math.round(opts.spanCells ?? 6)));
  const gridRes = Math.max(16, Math.min(160, Math.round(opts.gridRes ?? 72)));
  const cellsAround = Math.max(1, Math.floor(spec.circumferenceM / MODEL_SITE_CELL_M));
  const halfSpanM = spanCells * MODEL_SITE_CELL_M * 0.5;
  const safeCenterS = Number.isFinite(opts.centerS_m)
    ? floorMod(opts.centerS_m, spec.circumferenceM)
    : 0;
  const safeCenterU = Number.isFinite(opts.centerU_m) ? (opts.centerU_m as number) : 0;

  const csStart = Math.floor((safeCenterS - halfSpanM) / MODEL_SITE_CELL_M);
  const cuSpan = spanCells;
  const maxCu = Math.max(0, Math.floor((ctx.halfWidthM - 1) / MODEL_SITE_CELL_M));
  const desiredCuMid = Math.floor(safeCenterU / MODEL_SITE_CELL_M);
  const cuStart = Math.max(
    -maxCu,
    Math.min(maxCu - cuSpan + 1, desiredCuMid - Math.floor(cuSpan / 2)),
  );
  const cuEnd = Math.min(maxCu, cuStart + cuSpan - 1);

  const sMinM = csStart * MODEL_SITE_CELL_M;
  const sMaxM = (csStart + spanCells) * MODEL_SITE_CELL_M;
  const uMinM = cuStart * MODEL_SITE_CELL_M;
  const uMaxM = (cuEnd + 1) * MODEL_SITE_CELL_M;

  const cells: ModelCellSummary[] = [];
  const sites: ModelSiteRow[] = [];
  const countsByKind: Record<string, number> = {};
  let maxBelt = 0;
  let totalClusters = 0;

  for (let i = 0; i < spanCells; i++) {
    const csRaw = csStart + i;
    const cs = floorMod(csRaw, cellsAround);
    const midS_m = (csRaw + 0.5) * MODEL_SITE_CELL_M;
    const belt = settlementBeltAt(ctx, floorMod(midS_m, spec.circumferenceM));
    if (belt > maxBelt) maxBelt = belt;

    for (let cu = cuStart; cu <= cuEnd; cu++) {
      const midU_m = (cu + 0.5) * MODEL_SITE_CELL_M;
      const clusterChance = clusterChanceAt(ctx, cs, cu);
      const tileSites = modelSitesFor(ctx, { level: 5, ts: cs, tu: cu }).sites;
      if (tileSites.length > 0) totalClusters++;

      cells.push({
        cs: csRaw,
        cu,
        midS_m,
        midU_m,
        belt,
        clusterChance,
        siteCount: tileSites.length,
      });

      for (let k = 0; k < tileSites.length; k++) {
        const site = tileSites[k] as ModelSite;
        const rawAbsS = site.pos.ts0 * TILE_BASE_M + site.pos.s;
        // Map back into the continuous `[sMinM, sMaxM)` window across seams cleanly.
        const deltaS = floorMod(rawAbsS - sMinM, spec.circumferenceM);
        const sAbsM = sMinM + deltaS;
        const kindKey: ModelKind = site.modelKind;
        countsByKind[kindKey] = (countsByKind[kindKey] ?? 0) + 1;
        sites.push({
          cs: csRaw,
          cu,
          sAbsM,
          uM: site.pos.u,
          site,
          dirS: dcos(site.yawRad),
          dirU: dsin(site.yawRad),
        });
      }
    }
  }

  const coarseHeightsM = new Float32Array(gridRes * gridRes);
  const beltSamples = new Float32Array(gridRes);
  const stepS = (sMaxM - sMinM) / gridRes;
  const stepU = (uMaxM - uMinM) / gridRes;
  for (let gx = 0; gx < gridRes; gx++) {
    const s = floorMod(sMinM + (gx + 0.5) * stepS, spec.circumferenceM);
    beltSamples[gx] = settlementBeltAt(ctx, s);
    const ts0 = Math.floor(s / TILE_BASE_M);
    const locS = s - ts0 * TILE_BASE_M;
    for (let gy = 0; gy < gridRes; gy++) {
      const u = uMinM + (gy + 0.5) * stepU;
      coarseHeightsM[gy * gridRes + gx] = baseHeightAt(ctx, ts0, locS, u);
    }
  }

  return {
    spec,
    ctx,
    sMinM,
    sMaxM,
    uMinM,
    uMaxM,
    spanCells,
    cells,
    sites,
    countsByKind,
    coarseCols: gridRes,
    coarseRows: gridRes,
    coarseHeightsM,
    seaLevelM: ctx.waterLevelM,
    beltSamples,
    maxBelt,
    totalClusters,
  };
}

/** Scans settlement belts around the ring to find a cell holding actual `modelSitesFor` ruins/stations. */
export function findDenseSettlementCenter(
  ctx: RingContext,
  opts: { readonly maxBeltsToCheck?: number } = {},
): { readonly centerS_m: number; readonly centerU_m: number; readonly foundSites: number } {
  const spec = ctx.spec;
  const maxBelts = Math.max(8, Math.min(96, Math.round(opts.maxBeltsToCheck ?? 40)));
  const beltCells = Math.max(1, Math.floor(spec.circumferenceM / MODEL_SITE_BELT_CELL_M));
  const cellsAround = Math.max(1, Math.floor(spec.circumferenceM / MODEL_SITE_CELL_M));
  const strideBelt = Math.max(1, Math.floor(beltCells / maxBelts));
  const maxCu = Math.max(0, Math.floor((ctx.halfWidthM - MODEL_SITE_CELL_M) / MODEL_SITE_CELL_M));

  let bestS = 0;
  let bestU = 0;
  let bestSites = 0;
  let bestBeltScore = -1;

  for (let b = 0; b < beltCells && b < maxBelts * strideBelt; b += strideBelt) {
    const midBeltS = (b + 0.5) * MODEL_SITE_BELT_CELL_M;
    const belt = settlementBeltAt(ctx, midBeltS);
    if (belt > bestBeltScore && bestSites === 0) {
      bestBeltScore = belt;
      bestS = midBeltS;
    }
    const baseCs = floorMod(Math.floor(midBeltS / MODEL_SITE_CELL_M), cellsAround);
    for (let ds = 0; ds < 6; ds++) {
      const cs = floorMod(baseCs + ds, cellsAround);
      for (let du = -Math.min(3, maxCu); du <= Math.min(3, maxCu); du++) {
        const res = modelSitesFor(ctx, { level: 5, ts: cs, tu: du });
        if (res.sites.length > bestSites) {
          bestSites = res.sites.length;
          bestS = (cs + 0.5) * MODEL_SITE_CELL_M;
          bestU = (du + 0.5) * MODEL_SITE_CELL_M;
          if (bestSites >= 3) {
            return { centerS_m: bestS, centerU_m: bestU, foundSites: bestSites };
          }
        }
      }
    }
  }
  return { centerS_m: bestS, centerU_m: bestU, foundSites: bestSites };
}

export function modelRuleSummary(condition: Condition): string {
  const rule = MODEL_SITE_RULES[condition] ?? MODEL_SITE_RULES.weathered;
  return `clusterChance=${(rule.clusterChance * 100).toFixed(0)}%, beltGain=${rule.beltGain}x, maxSites=${rule.maxSites}, stationChance=${(rule.stationChance * 100).toFixed(0)}%`;
}

export function siteFlowMagnitudeCheck(s: number, u: number): number {
  return dhypot(s, u);
}
