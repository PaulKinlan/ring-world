// Where built things stand (task `worldgen-model-sites`, design 03 "Features" and 28 "Sites").
//
// Sites come from a fixed lattice of 2,048 m cells laid over the whole ring, wider than any
// tile this accepts. Each cell may hold one cluster (an old settlement: an anchor building
// and a few ruins and props round it), decided by hashing the cell under the ring's seed.
// A cluster never leaves its cell, and every site's position, kind, yaw, scale and seed are
// functions of (cell, index) alone. A tile asks the cells it overlaps for their sites and
// keeps those inside its bounds, so neighbouring tiles, parents and children always agree,
// and the same ruin stands in the same place for everyone.
//
// Terrain decides only whether a site survives: never in water, never on ground steeper
// than 25 degrees. A cluster's layout (spacing, kinds) is fixed before terrain is read, so
// a site does not move when a neighbour is rejected.
//
// Yaw follows decision 2026-12-09-model-placement-and-lod (PR 1125) and core `Orientation`:
// radians in [0, 2π), 0 = the model's nose (+z in the file) along +s, positive turning +s
// toward +u, as the camera's yaw does. `pos.h` is the ground under the site's centre; the
// renderer tilts for curvature, and material slots (0..7) are the model's business, not ours.
//
// Integer hashes and + - * / only (detmath rule): no trigonometry. Angles are produced as
// numbers, never evaluated.
import {
  type Condition,
  floorMod,
  type ModelKind,
  type ModelSite,
  type ModelSites,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { deriveSeed, hash2, hash3, seed32, toUnit } from '@arcward/rng';
import { provinceBlendAt, type RingContext } from '../context/ring-context.ts';
import { worldgenRootSeed } from '../context/seed-lineage.ts';
import { groundAndWaterAt, materialAt } from '../terrain/layers.ts';
import type { WaterInfo } from '../water/carve/valley.ts';
import {
  isModelSitePosInOneillWindow,
  ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
  oneillModelSiteBandPairCount,
  resolveModelSiteProfileForSpec,
} from './option-b.ts';
import {
  clusterChanceAtWasm,
  clusterChanceBatchWasm,
  modelKindFromCode,
  settlementBeltAtWasm,
  tileCandidatesViewWasm,
} from './wasm/runtime.ts';

/** Edge of a placement cell, metres. One cluster at most per cell. A level-5 tile. */
export const MODEL_SITE_CELL_M = 2048;
/** The tile level the worker is expected to ask at (256 m, like plants). Any level up to the max works. */
export const MODEL_SITE_TILE_LEVEL = 2;
/** Largest tile level accepted (8,192 m: 16 cells). */
export const MODEL_SITE_MAX_LEVEL = 7;
/** Most sites one cluster can hold. */
export const MODEL_SITE_MAX_PER_CLUSTER = 8;
/** No two sites of a cluster are closer than this, metres. */
export const MODEL_SITE_MIN_SPACING_M = 24;
/** Steepest ground a site may stand on, degrees (as its tangent below). */
export const MODEL_SITE_MAX_SLOPE_DEG = 25;
/** tan(25°), written out so no trigonometry runs. */
export const MODEL_SITE_MAX_SLOPE_TAN = 0.4663076581549986;
/** Half the footprint over which slope and water are judged, metres. */
export const MODEL_SITE_FOOTPRINT_HALF_M = 4;
/** Length along the ring of the noise that lays out old settlement belts, metres. */
export const MODEL_SITE_BELT_CELL_M = 65536;

const TWO_PI = 6.283185307179586;
const HALF_PI = 1.5707963267948966;
const CLUSTER_MIN_RADIUS_M = 80;
const CLUSTER_MAX_RADIUS_M = 320;
/** Keeps a cluster's footprints off its cell's edge. */
const CELL_MARGIN_M = 16;
const MAX_SLOPE_TAN_SQ = MODEL_SITE_MAX_SLOPE_TAN * MODEL_SITE_MAX_SLOPE_TAN;

/** How a ring's condition shapes its settlements. */
export interface ConditionRule {
  /** Chance a cell holds a cluster, before belts, provinces and rims. */
  clusterChance: number;
  /** Multiplier on that chance inside an old settlement belt. */
  beltGain: number;
  /** Most sites per cluster (at least 1). */
  maxSites: number;
  /** Chance a cluster's anchor is a station rather than a ruin. */
  stationChance: number;
}

/** Failing and wrecked rings carry dense ruins along their old settlement belts (task spec). */
export const MODEL_SITE_RULES: Readonly<Record<Condition, ConditionRule>> = {
  pristine: { clusterChance: 0.03, beltGain: 1.5, maxSites: 3, stationChance: 0.6 },
  weathered: { clusterChance: 0.06, beltGain: 2, maxSites: 5, stationChance: 0.45 },
  failing: { clusterChance: 0.1, beltGain: 6, maxSites: 7, stationChance: 0.3 },
  wrecked: { clusterChance: 0.12, beltGain: 7, maxSites: 8, stationChance: 0.15 },
};
/** No cell is certain to hold a cluster. */
const MAX_CLUSTER_CHANCE = 0.85;

// Hash stream salts, one per decision.
const SALT_CLUSTER = 0x6d6f_6431;
const SALT_LAYOUT = 0x6d6f_6432;
const SALT_SITE_A = 0x6d6f_6433;
const SALT_SITE_B = 0x6d6f_6434;
const SALT_SITE_SEED = 0x6d6f_6435;
const SALT_BELT = 0x6d6f_6436;
const SALT_PROVINCE = 0x6d6f_6437;

interface SiteSeeds {
  readonly seed: number;
  readonly cellsAround: number;
  readonly beltCellsAround: number;
  readonly rule: ConditionRule;
  readonly optBPairs: number;
  readonly optBWindowMargin: number;
  readonly checkFoundationMat: boolean;
}

const seedsByCtx = new WeakMap<RingContext, SiteSeeds>();

function seedsFor(ctx: RingContext): SiteSeeds {
  let seeds = seedsByCtx.get(ctx);
  if (!seeds) {
    const spec = ctx.spec;
    const baseRule = Object.hasOwn(MODEL_SITE_RULES, spec.condition)
      ? MODEL_SITE_RULES[spec.condition]
      : MODEL_SITE_RULES.weathered;
    const profile = resolveModelSiteProfileForSpec(spec);
    const optBPairs = oneillModelSiteBandPairCount(spec);
    const isCustomProfile = profile.densityScale !== 1 || profile.stationBias !== 1;
    const rule: ConditionRule = isCustomProfile
      ? {
          clusterChance: clamp(
            baseRule.clusterChance * profile.densityScale,
            0.005,
            MAX_CLUSTER_CHANCE,
          ),
          beltGain: baseRule.beltGain,
          maxSites: baseRule.maxSites,
          stationChance: clamp(baseRule.stationChance * profile.stationBias, 0.05, 0.95),
        }
      : baseRule;
    const validCirc = Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0;
    const optBWindowMargin =
      optBPairs > 0 && validCirc
        ? ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC +
          Math.min(0.05, (MODEL_SITE_FOOTPRINT_HALF_M + 2) / spec.circumferenceM)
        : 0;
    seeds = {
      seed: seed32(deriveSeed(worldgenRootSeed(spec), 'model-sites')),
      cellsAround: validCirc ? spec.circumferenceM / MODEL_SITE_CELL_M : 0,
      beltCellsAround: validCirc ? spec.circumferenceM / MODEL_SITE_BELT_CELL_M : 0,
      rule,
      optBPairs,
      optBWindowMargin,
      checkFoundationMat: optBPairs > 0 || isCustomProfile,
    };
    seedsByCtx.set(ctx, seeds);
  }
  return seeds;
}

/**
 * 0..1: how strongly the place at `sAbs` metres along the ring lies in an old settlement
 * belt. Smooth value noise along the ring, thresholded so roughly a quarter of the ring is belt.
 */
export function settlementBeltAt(ctx: RingContext, sAbs: number): number {
  if (!Number.isFinite(sAbs)) return 0;
  const seeds = seedsFor(ctx);
  if (!Number.isFinite(seeds.beltCellsAround) || !(seeds.beltCellsAround > 0)) return 0;
  const wasmBelt = settlementBeltAtWasm(seeds.seed, seeds.beltCellsAround, sAbs);
  if (wasmBelt !== null) return wasmBelt;
  const rawX = sAbs / MODEL_SITE_BELT_CELL_M;
  const x =
    Math.abs(rawX) > 1e15 ? floorMod(sAbs, ctx.spec.circumferenceM) / MODEL_SITE_BELT_CELL_M : rawX;
  const i0 = Math.floor(x);
  const t = x - i0;
  const a = toUnit(hash2(seeds.seed ^ SALT_BELT, floorMod(i0, seeds.beltCellsAround), 0));
  const b = toUnit(hash2(seeds.seed ^ SALT_BELT, floorMod(i0 + 1, seeds.beltCellsAround), 0));
  const v = a + (b - a) * (t * t * (3 - 2 * t));
  return smoothstep(0.55, 0.7, v);
}

/**
 * Chance that cell (cs, cu) holds a cluster: the condition's base chance, raised inside
 * settlement belts, varied per province (some were more settled than others) and faded out
 * toward the rim walls. `cs` is wrapped defensively if outside `[0, cellsAround)`.
 */
export function clusterChanceAt(ctx: RingContext, cs: number, cu: number): number {
  if (!Number.isFinite(cs) || !Number.isFinite(cu)) return 0;
  if (!Number.isFinite(ctx.invHalfWidthM) || !(ctx.invHalfWidthM > 0)) return 0;
  const seeds = seedsFor(ctx);
  if (!Number.isFinite(seeds.cellsAround) || !(seeds.cellsAround > 0)) return 0;
  const rule = seeds.rule;
  const wasmChance = clusterChanceAtWasm(
    ctx,
    seeds.seed,
    seeds.cellsAround,
    seeds.beltCellsAround,
    rule.clusterChance,
    rule.beltGain,
    cs,
    cu,
  );
  if (wasmChance !== null) return wasmChance;
  const wrappedCs = cs >= 0 && cs < seeds.cellsAround ? cs : floorMod(cs, seeds.cellsAround);
  const sMid = (wrappedCs + 0.5) * MODEL_SITE_CELL_M;
  const uMid = (cu + 0.5) * MODEL_SITE_CELL_M;
  const uRel = Math.abs(uMid) * ctx.invHalfWidthM;
  if (!(uRel < 1)) return 0;
  const rim = 1 - smoothstep(0.75, 0.95, uRel);
  const belt = settlementBeltAt(ctx, sMid);
  const beltGain = 1 + (rule.beltGain - 1) * belt;
  const ts0 = Math.floor(sMid / TILE_BASE_M);
  const prov = provinceBlendAt(ctx, ts0, sMid - ts0 * TILE_BASE_M, uMid);
  const provGain = 0.5 + toUnit(hash2(seeds.seed ^ SALT_PROVINCE, prov.cellS | 0, prov.cellU | 0));
  const p = rule.clusterChance * beltGain * provGain * rim;
  return Number.isFinite(p) ? Math.min(p, MAX_CLUSTER_CHANCE) : 0;
}

/** Batch-evaluates `clusterChanceAt` across `count` `(csList[i], cuList[i])` cell pairs. */
export function clusterChanceBatch(
  ctx: RingContext,
  csList: Int32Array,
  cuList: Int32Array,
  count: number,
  outChances: Float64Array,
): void {
  if (!(count > 0)) return;
  const n = Math.min(count, csList.length, cuList.length, outChances.length);
  if (n <= 0) return;
  const seeds = seedsFor(ctx);
  if (!Number.isFinite(seeds.cellsAround) || !(seeds.cellsAround > 0)) {
    outChances.fill(0, 0, n);
    return;
  }
  if (
    clusterChanceBatchWasm(
      ctx,
      seeds.seed,
      seeds.cellsAround,
      seeds.beltCellsAround,
      seeds.rule.clusterChance,
      seeds.rule.beltGain,
      csList,
      cuList,
      n,
      outChances,
    )
  ) {
    return;
  }
  for (let i = 0; i < n; i++) {
    outChances[i] = clusterChanceAt(ctx, csList[i] as number, cuList[i] as number);
  }
}

/** A site before terrain is consulted: absolute s along the ring (wrapped), u across. */
interface Candidate {
  sAbs: number;
  u: number;
  modelKind: ModelKind;
  yawRad: number;
  scale: number;
  seed: number;
}

// Per-cluster scratch: offsets of the candidates already laid out, for spacing.
const layoutS = new Float64Array(MODEL_SITE_MAX_PER_CLUSTER);
const layoutU = new Float64Array(MODEL_SITE_MAX_PER_CLUSTER);

/** The hash's halves swapped: a second uniform from the same well-mixed 32 bits. */
function rot16(h: number): number {
  return ((h << 16) | (h >>> 16)) >>> 0;
}

function wrapAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  if (a >= 0 && a < TWO_PI) return a;
  if (a >= TWO_PI && a < TWO_PI * 2) return a - TWO_PI;
  if (a < 0 && a >= -TWO_PI) return a + TWO_PI;
  return floorMod(a, TWO_PI);
}

/** Lays out cell (cs, cu)'s cluster, pushing every candidate (before terrain) to `out`. */
function clusterCandidates(ctx: RingContext, cs: number, cu: number, out: Candidate[]): void {
  const seeds = seedsFor(ctx);
  const seed = seeds.seed;
  const hc = hash2(seed ^ SALT_CLUSTER, cs, cu);
  if (toUnit(hc) >= clusterChanceAt(ctx, cs, cu)) return;

  const rule = seeds.rule;
  const h1 = hash3(seed ^ SALT_LAYOUT, cs, cu, 1);
  const h2 = hash3(seed ^ SALT_LAYOUT, cs, cu, 2);
  const h3 = hash3(seed ^ SALT_LAYOUT, cs, cu, 3);
  const h4 = hash3(seed ^ SALT_LAYOUT, cs, cu, 4);
  const radius = CLUSTER_MIN_RADIUS_M + (CLUSTER_MAX_RADIUS_M - CLUSTER_MIN_RADIUS_M) * toUnit(h1);
  const inset = radius + CELL_MARGIN_M;
  const span = MODEL_SITE_CELL_M - 2 * inset;
  const cS = inset + span * toUnit(h2);
  const cU = inset + span * toUnit(h3);
  const count = 1 + Math.floor(toUnit(h4) * rule.maxSites);
  const axisYaw = toUnit(hash3(seed ^ SALT_LAYOUT, cs, cu, 5)) * TWO_PI;
  const anchorIsStation = toUnit(hash3(seed ^ SALT_LAYOUT, cs, cu, 6)) < rule.stationChance;
  const cellS0 = cs * MODEL_SITE_CELL_M;
  const cellU0 = cu * MODEL_SITE_CELL_M;

  let laid = 0;
  for (let i = 0; i < count; i++) {
    const a = hash3(seed ^ SALT_SITE_A, cs, cu, i);
    const b = hash3(seed ^ SALT_SITE_B, cs, cu, i);
    const a2 = hash3(seed ^ SALT_SITE_A, cs, cu, i + MODEL_SITE_MAX_PER_CLUSTER);
    const b2 = hash3(seed ^ SALT_SITE_B, cs, cu, i + MODEL_SITE_MAX_PER_CLUSTER);
    // Anchor at the centre; the rest spread round it, denser near the middle
    // (sum of two uniforms: a triangular spread with no trigonometry).
    let dS = 0;
    let dU = 0;
    if (i > 0) {
      dS = radius * (toUnit(a) + toUnit(a2) - 1);
      dU = radius * (toUnit(b) + toUnit(b2) - 1);
      let tooClose = false;
      for (let j = 0; j < laid; j++) {
        const es = dS - (layoutS[j] as number);
        const eu = dU - (layoutU[j] as number);
        if (es * es + eu * eu < MODEL_SITE_MIN_SPACING_M * MODEL_SITE_MIN_SPACING_M) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
    }
    layoutS[laid] = dS;
    layoutU[laid] = dU;
    laid++;

    const pick = toUnit(a2 ^ b);
    let modelKind: ModelKind;
    let yawRad: number;
    let scale: number;
    const jitter = toUnit(rot16(b)) - 0.5;
    if (i === 0) {
      modelKind = anchorIsStation ? 'station' : 'ruin';
      yawRad = axisYaw;
      scale = anchorIsStation ? 0.9 + 0.2 * toUnit(rot16(a)) : 0.9 + 0.5 * toUnit(rot16(a));
    } else if (pick < 0.6) {
      // Ruins keep to the settlement's grid: a quarter turn off the axis, give or take.
      modelKind = 'ruin';
      yawRad = wrapAngle(axisYaw + Math.floor(toUnit(rot16(b2)) * 4) * HALF_PI + jitter * 0.16);
      scale = 0.8 + 0.6 * toUnit(rot16(a));
    } else {
      modelKind = 'prop';
      yawRad = toUnit(rot16(a2)) * TWO_PI;
      scale = 0.7 + 0.6 * toUnit(rot16(a));
    }

    out.push({
      sAbs: cellS0 + cS + dS,
      u: cellU0 + cU + dU,
      modelKind,
      yawRad,
      scale,
      seed: hash3(seed ^ SALT_SITE_SEED, cs, cu, i),
    });
  }
}

const info: WaterInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };
const candidates: Candidate[] = [];

/**
 * Height of dry, gentle ground under a footprint centred at (ts0, s, u), or NaN if any of
 * the footprint is in water, below the sea, past the rim, or steeper than 25 degrees.
 */
function standingHeight(ctx: RingContext, ts0: number, s: number, u: number): number {
  const f = MODEL_SITE_FOOTPRINT_HALF_M;
  if (Math.abs(u) + f > ctx.halfWidthM) return Number.NaN;
  const seeds = seedsFor(ctx);
  if (
    seeds.optBPairs > 0 &&
    (isModelSitePosInOneillWindow(ctx.spec, ts0, s, seeds.optBWindowMargin) ||
      isModelSitePosInOneillWindow(ctx.spec, ts0, s + f, seeds.optBWindowMargin) ||
      isModelSitePosInOneillWindow(ctx.spec, ts0, s - f, seeds.optBWindowMargin))
  ) {
    return Number.NaN;
  }
  const sea = ctx.waterLevelM;
  const h0 = groundAndWaterAt(ctx, ts0, s, u, info);
  if (info.kind !== 0 || !Number.isFinite(h0) || !(h0 > sea)) return Number.NaN;
  if (seeds.checkFoundationMat && materialAt(ctx, ts0, s, u) === ctx.materialIds.foundation) {
    return Number.NaN;
  }
  const hsp = groundAndWaterAt(ctx, ts0, s + f, u, info);
  if (info.kind !== 0 || !Number.isFinite(hsp) || !(hsp > sea)) return Number.NaN;
  const hsm = groundAndWaterAt(ctx, ts0, s - f, u, info);
  if (info.kind !== 0 || !Number.isFinite(hsm) || !(hsm > sea)) return Number.NaN;
  const hup = groundAndWaterAt(ctx, ts0, s, u + f, info);
  if (info.kind !== 0 || !Number.isFinite(hup) || !(hup > sea)) return Number.NaN;
  const hum = groundAndWaterAt(ctx, ts0, s, u - f, info);
  if (info.kind !== 0 || !Number.isFinite(hum) || !(hum > sea)) return Number.NaN;
  const inv = 1 / (2 * f);
  const gs = (hsp - hsm) * inv;
  const gu = (hup - hum) * inv;
  // Each one-sided rise too, so a cliff edge under half the footprint is caught.
  const r = MAX_SLOPE_TAN_SQ * f * f;
  const d1 = hsp - h0;
  const d2 = hsm - h0;
  const d3 = hup - h0;
  const d4 = hum - h0;
  if (!(gs * gs + gu * gu <= MAX_SLOPE_TAN_SQ)) return Number.NaN;
  if (!(d1 * d1 <= r) || !(d2 * d2 <= r) || !(d3 * d3 <= r) || !(d4 * d4 <= r)) return Number.NaN;
  return h0;
}

function appendSiteIfStanding(
  ctx: RingContext,
  sAbs: number,
  u: number,
  modelKind: ModelKind,
  yawRad: number,
  scale: number,
  seed: number,
  sites: ModelSite[],
): void {
  const ts0 = Math.floor(sAbs / TILE_BASE_M);
  const s = sAbs - ts0 * TILE_BASE_M;
  const h = standingHeight(ctx, ts0, s, u);
  if (Number.isNaN(h)) return;
  sites.push({
    modelKind,
    pos: { ts0, s, u, h },
    yawRad,
    scale,
    seed,
  });
}

/**
 * The built things standing in a tile: sparse, clustered sites decided from the seed alone
 * (most tiles have none). Never in water or on slopes over 25 degrees. Pure and
 * deterministic: any tile at any level up to `MODEL_SITE_MAX_LEVEL` agrees with its
 * neighbours, parents and children about every site. Sites are ordered by cell, then by
 * index in the cluster.
 */
export function modelSitesFor(ctx: RingContext, key: TileKey): ModelSites {
  if (!key || typeof key !== 'object') {
    throw new RangeError('modelSitesFor: tile key must be an object');
  }
  if (!Number.isInteger(key.level) || key.level < 0 || key.level > MODEL_SITE_MAX_LEVEL) {
    throw new RangeError(
      `modelSitesFor: tile level must be an integer in [0, ${MODEL_SITE_MAX_LEVEL}], got ${key.level}`,
    );
  }
  if (!Number.isSafeInteger(key.ts) || !Number.isSafeInteger(key.tu)) {
    throw new RangeError(
      `modelSitesFor: tile coordinates (${key.ts}, ${key.tu}) must be safe integers`,
    );
  }
  const edge = tileEdgeM(key.level);
  const circM = ctx.spec.circumferenceM;
  const nAround = Number.isFinite(circM) && circM > 0 ? tilesAround(key.level, circM) : 0;
  if (
    !Number.isFinite(nAround) ||
    !(nAround > 0) ||
    !Number.isFinite(ctx.halfWidthM) ||
    !(ctx.halfWidthM > 0)
  ) {
    return { key: { level: key.level, ts: 0, tu: key.tu }, sites: [] };
  }
  const ts = floorMod(key.ts, nAround);
  const outKey: TileKey = { level: key.level, ts, tu: key.tu };
  const sites: ModelSite[] = [];

  const sMin = ts * edge;
  const sMax = sMin + edge;
  const uMin = key.tu * edge;
  const uMax = uMin + edge;
  if (uMax <= -ctx.halfWidthM || uMin >= ctx.halfWidthM) return { key: outKey, sites };

  // Tiles and cells are both powers of two of 64 m aligned to 0, so a tile is either
  // inside one cell or an exact block of them.
  const cellsPerEdge = edge > MODEL_SITE_CELL_M ? edge / MODEL_SITE_CELL_M : 1;
  const cs0 = Math.floor(sMin / MODEL_SITE_CELL_M);
  const cu0 = Math.floor(uMin / MODEL_SITE_CELL_M);

  try {
    const seeds = seedsFor(ctx);
    const view = tileCandidatesViewWasm(
      ctx,
      seeds.seed,
      seeds.cellsAround,
      seeds.beltCellsAround,
      seeds.rule.clusterChance,
      seeds.rule.beltGain,
      seeds.rule.maxSites,
      seeds.rule.stationChance,
      cs0,
      cu0,
      cellsPerEdge,
      sMin,
      sMax,
      uMin,
      uMax,
    );
    if (view !== null) {
      for (let k = 0; k < view.count; k++) {
        appendSiteIfStanding(
          ctx,
          view.sAbs[k] as number,
          view.u[k] as number,
          modelKindFromCode(view.kind[k] as number),
          view.yaw[k] as number,
          view.scale[k] as number,
          view.seed[k] as number,
          sites,
        );
      }
    } else {
      for (let i = 0; i < cellsPerEdge; i++) {
        const cs = cs0 + i;
        for (let j = 0; j < cellsPerEdge; j++) {
          const cu = cu0 + j;
          candidates.length = 0;
          clusterCandidates(ctx, cs, cu, candidates);
          for (let k = 0; k < candidates.length; k++) {
            const c = candidates[k] as Candidate;
            if (c.sAbs < sMin || c.sAbs >= sMax || c.u < uMin || c.u >= uMax) continue;
            appendSiteIfStanding(ctx, c.sAbs, c.u, c.modelKind, c.yawRad, c.scale, c.seed, sites);
          }
        }
      }
    }
  } finally {
    candidates.length = 0;
  }
  return { key: outKey, sites };
}
