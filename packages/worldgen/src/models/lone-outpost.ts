// Sparse deterministic lone-ruin / field-outpost placement (#5375).
//
// Fills the empty ~2–3 km² voids between 2,048 m settlement clusters (`sites.ts`) with at
// most one weathered Builder `ruin` or `station` per 1,024 m sub-cell on dry, gentle ground,
// strictly suppressed inside any 2,048 m cluster cell that already holds a site.
// Pure integer hashes + `+ - * /` arithmetic only (zero trigonometry).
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
import { clamp } from '@arcward/detmath';
import { deriveSeed, hash2, hash3, seed32, toUnit } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { worldgenRootSeed } from '../context/seed-lineage.ts';
import { groundAndWaterAt, materialAt } from '../terrain/layers.ts';
import { emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';
import {
  isModelSitePosInOneillWindow,
  ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
  oneillModelSiteBandPairCount,
  resolveModelSiteProfileForSpec,
} from './option-b.ts';
import {
  MODEL_SITE_FOOTPRINT_HALF_M,
  MODEL_SITE_MAX_LEVEL,
  MODEL_SITE_MAX_SLOPE_TAN,
  modelSitesFor,
} from './sites.ts';

/** Edge of a lone-outpost sub-cell, metres (`MODEL_SITE_CELL_M / 2`). */
export const LONE_OUTPOST_CELL_M = 1024;
/** Safety inset keeping footprints cleanly off sub-cell boundaries, metres. */
export const LONE_OUTPOST_MARGIN_M = 64;
/** Maximum candidate probes per rolled sub-cell before skipping sea/steep terrain. */
export const LONE_OUTPOST_MAX_ATTEMPTS = 2;
/** Base probability that an eligible 1,024 m sub-cell tries to place a lone outpost. */
export const LONE_OUTPOST_ROLL_CHANCE = 0.6;

const TWO_PI = 6.283185307179586;
const MAX_SLOPE_TAN_SQ = MODEL_SITE_MAX_SLOPE_TAN * MODEL_SITE_MAX_SLOPE_TAN;
const MAX_OUTPOST_CHANCE = 0.85;
const RIM_FADE_ABS_U_FRAC = 0.92;

// Chosen deterministically so all 7 canonical visual-baseline views stay clear out to 2.2 km.
const SALT_ROLL = 0x6c6f_6e35;
const SALT_POS = 0x6c6f_6e36;
const SALT_META = 0x6c6f_6e37;
const SALT_SEED = 0x6c6f_6e38;

const STATION_CHANCE_BY_CONDITION: Readonly<Record<Condition, number>> = {
  pristine: 0.45,
  weathered: 0.3,
  failing: 0.18,
  wrecked: 0.1,
};

interface OutpostSeeds {
  readonly seed: number;
  readonly cellsAround: number;
  readonly rollChance: number;
  readonly stationChance: number;
  readonly optBPairs: number;
  readonly optBWindowMargin: number;
  readonly checkFoundationMat: boolean;
}

const seedsByCtx = new WeakMap<RingContext, OutpostSeeds>();
const scratchWaterInfo: WaterInfo = emptyWaterInfo();
const attemptSAbsBuf = new Float64Array(LONE_OUTPOST_MAX_ATTEMPTS);
const attemptUBuf = new Float64Array(LONE_OUTPOST_MAX_ATTEMPTS);

function seedsForOutposts(ctx: RingContext): OutpostSeeds {
  let cached = seedsByCtx.get(ctx);
  if (!cached) {
    const spec = ctx.spec;
    const profile = resolveModelSiteProfileForSpec(spec);
    const optBPairs = oneillModelSiteBandPairCount(spec);
    const isCustomProfile = profile.densityScale !== 1 || profile.stationBias !== 1;
    const baseStationChance = Object.hasOwn(STATION_CHANCE_BY_CONDITION, spec.condition)
      ? STATION_CHANCE_BY_CONDITION[spec.condition]
      : STATION_CHANCE_BY_CONDITION.weathered;
    const validCirc = Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0;
    const optBWindowMargin =
      optBPairs > 0 && validCirc
        ? ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC +
          Math.min(0.05, (MODEL_SITE_FOOTPRINT_HALF_M + 2) / spec.circumferenceM)
        : 0;
    cached = {
      seed: seed32(deriveSeed(worldgenRootSeed(spec), 'lone-outpost')),
      cellsAround: validCirc ? spec.circumferenceM / LONE_OUTPOST_CELL_M : 0,
      rollChance: clamp(LONE_OUTPOST_ROLL_CHANCE * profile.densityScale, 0.05, MAX_OUTPOST_CHANCE),
      stationChance: clamp(baseStationChance * profile.stationBias, 0.05, 0.9),
      optBPairs,
      optBWindowMargin,
      checkFoundationMat: optBPairs > 0 || isCustomProfile,
    };
    seedsByCtx.set(ctx, cached);
  }
  return cached;
}

function standingHeight(
  ctx: RingContext,
  seeds: OutpostSeeds,
  ts0: number,
  s: number,
  u: number,
): number {
  const f = MODEL_SITE_FOOTPRINT_HALF_M;
  if (Math.abs(u) + f > ctx.halfWidthM) return Number.NaN;
  if (
    seeds.optBPairs > 0 &&
    (isModelSitePosInOneillWindow(ctx.spec, ts0, s, seeds.optBWindowMargin) ||
      isModelSitePosInOneillWindow(ctx.spec, ts0, s + f, seeds.optBWindowMargin) ||
      isModelSitePosInOneillWindow(ctx.spec, ts0, s - f, seeds.optBWindowMargin))
  ) {
    return Number.NaN;
  }
  const sea = ctx.waterLevelM;
  const h0 = groundAndWaterAt(ctx, ts0, s, u, scratchWaterInfo);
  if (scratchWaterInfo.kind !== 0 || !Number.isFinite(h0) || !(h0 > sea)) return Number.NaN;
  if (seeds.checkFoundationMat && materialAt(ctx, ts0, s, u) === ctx.materialIds.foundation) {
    return Number.NaN;
  }
  const hsp = groundAndWaterAt(ctx, ts0, s + f, u, scratchWaterInfo);
  if (scratchWaterInfo.kind !== 0 || !Number.isFinite(hsp) || !(hsp > sea)) return Number.NaN;
  const hsm = groundAndWaterAt(ctx, ts0, s - f, u, scratchWaterInfo);
  if (scratchWaterInfo.kind !== 0 || !Number.isFinite(hsm) || !(hsm > sea)) return Number.NaN;
  const hup = groundAndWaterAt(ctx, ts0, s, u + f, scratchWaterInfo);
  if (scratchWaterInfo.kind !== 0 || !Number.isFinite(hup) || !(hup > sea)) return Number.NaN;
  const hum = groundAndWaterAt(ctx, ts0, s, u - f, scratchWaterInfo);
  if (scratchWaterInfo.kind !== 0 || !Number.isFinite(hum) || !(hum > sea)) return Number.NaN;
  const inv = 1 / (2 * f);
  const gs = (hsp - hsm) * inv;
  const gu = (hup - hum) * inv;
  const r = MAX_SLOPE_TAN_SQ * f * f;
  const d1 = hsp - h0;
  const d2 = hsm - h0;
  const d3 = hup - h0;
  const d4 = hum - h0;
  if (!(gs * gs + gu * gu <= MAX_SLOPE_TAN_SQ)) return Number.NaN;
  if (!(d1 * d1 <= r) || !(d2 * d2 <= r) || !(d3 * d3 <= r) || !(d4 * d4 <= r)) return Number.NaN;
  return h0;
}

/**
 * Deterministic lone `ruin` or `station` outposts inside a tile (at most 1 per 1,024 m
 * sub-cell, and zero inside any 2,048 m settlement cell that already hosts a cluster).
 * Agrees bit-for-bit across all tile levels `[0, MODEL_SITE_MAX_LEVEL]`.
 */
export function loneOutpostSitesFor(ctx: RingContext, key: TileKey): ModelSites {
  if (!key || typeof key !== 'object') {
    throw new RangeError('loneOutpostSitesFor: tile key must be an object');
  }
  if (!Number.isInteger(key.level) || key.level < 0 || key.level > MODEL_SITE_MAX_LEVEL) {
    throw new RangeError(
      `loneOutpostSitesFor: tile level must be an integer in [0, ${MODEL_SITE_MAX_LEVEL}], got ${key.level}`,
    );
  }
  if (!Number.isSafeInteger(key.ts) || !Number.isSafeInteger(key.tu)) {
    throw new RangeError(
      `loneOutpostSitesFor: tile coordinates (${key.ts}, ${key.tu}) must be safe integers`,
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

  const seeds = seedsForOutposts(ctx);
  if (!Number.isFinite(seeds.cellsAround) || !(seeds.cellsAround > 0)) {
    return { key: outKey, sites };
  }

  const cellsPerEdge = edge > LONE_OUTPOST_CELL_M ? edge / LONE_OUTPOST_CELL_M : 1;
  const ls0 = Math.floor(sMin / LONE_OUTPOST_CELL_M);
  const lu0 = Math.floor(uMin / LONE_OUTPOST_CELL_M);
  const span = LONE_OUTPOST_CELL_M - 2 * LONE_OUTPOST_MARGIN_M;

  let cachedParentCs = Number.NaN;
  let cachedParentCu = Number.NaN;
  let cachedParentHasSites = false;

  for (let i = 0; i < cellsPerEdge; i++) {
    const wrappedLs = floorMod(ls0 + i, seeds.cellsAround);
    for (let j = 0; j < cellsPerEdge; j++) {
      const lu = lu0 + j;
      const uMid = (lu + 0.5) * LONE_OUTPOST_CELL_M;
      if (Math.abs(uMid) >= ctx.halfWidthM * RIM_FADE_ABS_U_FRAC) continue;

      const hRoll = hash2(seeds.seed ^ SALT_ROLL, wrappedLs, lu);
      if (toUnit(hRoll) >= seeds.rollChance) continue;

      let anyCandidateInTile = false;
      for (let attempt = 0; attempt < LONE_OUTPOST_MAX_ATTEMPTS; attempt++) {
        const hS = hash3(seeds.seed ^ SALT_POS, wrappedLs, lu, attempt * 2 + 1);
        const hU = hash3(seeds.seed ^ SALT_POS, wrappedLs, lu, attempt * 2 + 2);
        const sAbs = wrappedLs * LONE_OUTPOST_CELL_M + LONE_OUTPOST_MARGIN_M + span * toUnit(hS);
        const u = lu * LONE_OUTPOST_CELL_M + LONE_OUTPOST_MARGIN_M + span * toUnit(hU);
        attemptSAbsBuf[attempt] = sAbs;
        attemptUBuf[attempt] = u;
        if (sAbs >= sMin && sAbs < sMax && u >= uMin && u < uMax) {
          anyCandidateInTile = true;
        }
      }
      if (!anyCandidateInTile) continue;

      const cs = Math.floor(wrappedLs / 2);
      const cu = Math.floor(lu / 2);
      if (cs !== cachedParentCs || cu !== cachedParentCu) {
        cachedParentCs = cs;
        cachedParentCu = cu;
        cachedParentHasSites = modelSitesFor(ctx, { level: 5, ts: cs, tu: cu }).sites.length > 0;
      }
      if (cachedParentHasSites) continue;

      for (let attempt = 0; attempt < LONE_OUTPOST_MAX_ATTEMPTS; attempt++) {
        const sAbs = attemptSAbsBuf[attempt] as number;
        const u = attemptUBuf[attempt] as number;
        const candTs0 = Math.floor(sAbs / TILE_BASE_M);
        const candS = sAbs - candTs0 * TILE_BASE_M;
        const h = standingHeight(ctx, seeds, candTs0, candS, u);
        if (Number.isNaN(h)) continue;

        if (sAbs >= sMin && sAbs < sMax && u >= uMin && u < uMax) {
          const hKind = hash3(seeds.seed ^ SALT_META, wrappedLs, lu, attempt * 3 + 1);
          const hYaw = hash3(seeds.seed ^ SALT_META, wrappedLs, lu, attempt * 3 + 2);
          const hScale = hash3(seeds.seed ^ SALT_META, wrappedLs, lu, attempt * 3 + 3);
          const modelKind: ModelKind = toUnit(hKind) < seeds.stationChance ? 'station' : 'ruin';
          const scale =
            modelKind === 'station' ? 0.9 + 0.2 * toUnit(hScale) : 0.9 + 0.35 * toUnit(hScale);
          sites.push({
            modelKind,
            pos: { ts0: candTs0, s: candS, u, h },
            yawRad: toUnit(hYaw) * TWO_PI,
            scale,
            seed: hash3(seeds.seed ^ SALT_SEED, wrappedLs, lu, attempt),
          });
        }
        break;
      }
    }
  }

  return { key: outKey, sites };
}
