// The plants of planted groves in one plant tile, in the instance layout wild plants use
// (`PlantTile`, design 56: "an overlay on top of the generated cover"). Pure: the same
// records and time always give the same plants, and a plant never moves once it has sprouted.
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  TILE_BASE_M,
  type TileKey,
  tilesAround,
} from '@arcward/core';
import { smoothstep } from '@arcward/detmath';
import { hash3 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import {
  type CompiledPlantSpecies,
  getPlantContext,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
} from '../life/placement/density.ts';
import { groundAndWaterAt } from '../terrain/layers.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import { GROVE_MAX_RADIUS_M, groveExtent, grovePlantGrowth } from './extent.ts';
import { groveFit } from './fit.ts';
import { groveLineage } from './lineage.ts';
import type { GroveFit, Planting } from './types.ts';

/**
 * Most grove plants one tile carries. Each plant costs a full-detail ground sample (about a
 * microsecond), so this cap is what holds the 0.3 ms budget; the lowest ranks are kept, as for
 * wild plants. One full-grown grove (about 208 plants over up to four tiles) stays under it.
 */
export const GROVE_TILE_CAP = 208;
/** Ground samples per tile. Sites that turn out under water are not replaced. */
const GROUND_SAMPLE_CAP = GROVE_TILE_CAP;
/** Share of a grove's plant sites that hold a plant when the fit is perfect. */
const SITE_FILL = 0.8;
/** Plants a hectare in a planted grove: the species' wild density, held to this range. */
const MIN_GROVE_DENSITY_PER_HA = 60;
const MAX_GROVE_DENSITY_PER_HA = 72;
/** A just-sprouted plant is this share of its full size. */
const SPROUT_SCALE = 0.15;

const TWO_PI = 2 * Math.PI;
const INV_65536 = 1 / 65536;
const INV_2_32 = 1 / 0x1_0000_0000;
const LEVEL0_PER_PLANT_TILE = PLANT_TILE_EDGE_M / TILE_BASE_M;

const water = emptyWaterInfo();
// Candidate sites of one call, before any ground is sampled.
const SCRATCH_CAP = 4096;
const candDs = new Float32Array(SCRATCH_CAP);
const candDu = new Float32Array(SCRATCH_CAP);
const candSize = new Float32Array(SCRATCH_CAP);
const candSpecies = new Uint16Array(SCRATCH_CAP);
const candSeed = new Int32Array(SCRATCH_CAP);
const candI = new Int32Array(SCRATCH_CAP);
const candJ = new Int32Array(SCRATCH_CAP);
/** Sort keys: rank * SCRATCH_CAP + candidate index, exact in a double (2^32 * 2^12 < 2^53). */
const candKey = new Float64Array(SCRATCH_CAP);
const candH = new Float32Array(SCRATCH_CAP);
const walkKey = new Float64Array(GROUND_SAMPLE_CAP);
const INV_SAMPLE_ROW_M = 1 / 16;
const outBuf = new Float32Array(GROVE_TILE_CAP * PLANT_INSTANCE_FLOATS);

const FIT_MEMO_MAX = 4096;
const fitMemo = new WeakMap<RingContext, Map<string, GroveFit>>();

function emptyTile(ctx: RingContext, key: TileKey): PlantTile {
  return { key, ringKey: ctx.ringKey, count: 0, instances: new Float32Array(0) };
}

/** 32-bit FNV-1a of the planting id, mixed with its species: where its plants stand. */
function plantingSeed(p: Planting): number {
  let h = 0x811c_9dc5;
  const id = String(p.id);
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return (h ^ Math.imul(p.speciesIndex + 1, 0x9e37_79b1)) | 0;
}

/** `groveFit` for a planting, remembered per ring (the fit of a record never changes). */
export function plantingFit(ctx: RingContext, planting: Planting): GroveFit {
  let memo = fitMemo.get(ctx);
  if (!memo) {
    memo = new Map();
    fitMemo.set(ctx, memo);
  }
  const { pos } = planting;
  const key = `${planting.speciesIndex}|${pos.ts0}|${pos.s}|${pos.u}`;
  let fit = memo.get(key);
  if (!fit) {
    fit = groveFit(ctx, groveLineage(ctx, planting.speciesIndex), pos);
    if (memo.size >= FIT_MEMO_MAX) memo.clear();
    memo.set(key, fit);
  }
  return fit;
}

function validPlanting(p: Planting, speciesCount: number): boolean {
  return (
    !!p &&
    typeof p === 'object' &&
    Number.isInteger(p.speciesIndex) &&
    p.speciesIndex >= 0 &&
    p.speciesIndex < speciesCount &&
    !!p.pos &&
    Number.isFinite(p.pos.ts0) &&
    Number.isFinite(p.pos.s) &&
    Number.isFinite(p.pos.u) &&
    Number.isFinite(p.plantedAtS)
  );
}

/**
 * The plants that planted groves put in the 256 m plant tile `key` at ring time `timeS`
 * (seconds, the clock `Planting.plantedAtS` uses). Same layout and ordering rule as
 * `placePlants`: any prefix of the instances is an evenly thinned subset. With no planting
 * near the tile the result is empty, so the world is exactly what it is today.
 *
 * Budget: under 0.3 ms a tile with 8 groves touching it.
 */
export function grovePlants(
  ctx: RingContext,
  plantings: readonly Planting[],
  key: TileKey,
  timeS: number,
): PlantTile {
  if (!key || typeof key !== 'object' || key.level !== PLANT_TILE_LEVEL) {
    throw new RangeError(`grovePlants: tile level must be ${PLANT_TILE_LEVEL} (256 m)`);
  }
  if (!Number.isSafeInteger(key.ts) || !Number.isSafeInteger(key.tu)) {
    throw new RangeError(`grovePlants: tile coordinates (${key.ts}, ${key.tu}) must be integers`);
  }
  const circumferenceM = ctx.spec.circumferenceM;
  const tilesAround2 = tilesAround(PLANT_TILE_LEVEL, circumferenceM);
  if (!(tilesAround2 > 0) || !(ctx.halfWidthM > 0)) {
    return emptyTile(ctx, { level: PLANT_TILE_LEVEL, ts: 0, tu: key.tu });
  }
  const wrappedTs = floorMod(key.ts, tilesAround2);
  const canonicalKey: TileKey = { level: PLANT_TILE_LEVEL, ts: wrappedTs, tu: key.tu };
  if (!plantings || plantings.length === 0 || !Number.isFinite(timeS)) {
    return emptyTile(ctx, canonicalKey);
  }

  const pctx = getPlantContext(ctx);
  const tileS0 = wrappedTs * PLANT_TILE_EDGE_M;
  const tileU0 = key.tu * PLANT_TILE_EDGE_M;
  const baseTs0 = wrappedTs * LEVEL0_PER_PLANT_TILE;
  const halfC = circumferenceM * 0.5;
  const halfW = ctx.halfWidthM;
  let n = 0;

  for (let pi = 0; pi < plantings.length && n < SCRATCH_CAP; pi++) {
    const planting = plantings[pi] as Planting;
    if (!validPlanting(planting, pctx.species.length)) continue;
    if (!(timeS > planting.plantedAtS)) continue;
    const sp = pctx.species[planting.speciesIndex] as CompiledPlantSpecies;
    if (!sp.isTree) continue;

    // Grove centre in the tile's frame (metres from its corner), the short way round.
    const { pos } = planting;
    let cS = floorMod(pos.ts0 * TILE_BASE_M + pos.s, circumferenceM) - tileS0;
    if (cS >= halfC) cS -= circumferenceM;
    else if (cS < -halfC) cS += circumferenceM;
    const cU = pos.u - tileU0;
    // Cheap reject on the hard size limit before paying for the fit.
    if (
      cS + GROVE_MAX_RADIUS_M < 0 ||
      cS - GROVE_MAX_RADIUS_M >= PLANT_TILE_EDGE_M ||
      cU + GROVE_MAX_RADIUS_M < 0 ||
      cU - GROVE_MAX_RADIUS_M >= PLANT_TILE_EDGE_M
    ) {
      continue;
    }
    const extent = groveExtent(planting, plantingFit(ctx, planting), timeS);
    const R = extent.radiusM;
    if (!(R > 0) || !(extent.density > 0)) continue;
    const x0 = Math.max(0, cS - R);
    const x1 = Math.min(PLANT_TILE_EDGE_M, cS + R);
    const y0 = Math.max(0, cU - R);
    const y1 = Math.min(PLANT_TILE_EDGE_M, cU + R);
    if (x0 >= x1 || y0 >= y1) continue;

    const densityPerHa = Math.min(
      MAX_GROVE_DENSITY_PER_HA,
      Math.max(MIN_GROVE_DENSITY_PER_HA, sp.data.densityPerHa),
    );
    const site = Math.sqrt(SITE_FILL / (densityPerHa * 1e-4));
    const invSite = 1 / site;
    const accept = SITE_FILL * extent.density;
    const seed = plantingSeed(planting);
    const rr = R * R;
    const i0 = Math.floor((x0 - cS) * invSite);
    const i1 = Math.floor((x1 - cS) * invSite);
    const j0 = Math.floor((y0 - cU) * invSite);
    const j1 = Math.floor((y1 - cU) * invSite);

    for (let j = j0; j <= j1 && n < SCRATCH_CAP; j++) {
      for (let i = i0; i <= i1 && n < SCRATCH_CAP; i++) {
        const hPos = hash3(seed, i, j, 0);
        const gx = (i + 0.1 + 0.8 * (hPos & 0xffff) * INV_65536) * site;
        const gu = (j + 0.1 + 0.8 * (hPos >>> 16) * INV_65536) * site;
        const d2 = gx * gx + gu * gu;
        if (d2 > rr) continue;
        const ds = cS + gx;
        const du = cU + gu;
        // A plant belongs to the one tile its position falls in.
        if (ds < 0 || ds >= PLANT_TILE_EDGE_M || du < 0 || du >= PLANT_TILE_EDGE_M) continue;
        if (hash3(seed, i, j, 1) * INV_2_32 >= accept) continue;
        const u = tileU0 + du;
        if (u < -halfW || u > halfW) continue;

        const growth = grovePlantGrowth(extent, Math.sqrt(d2));
        candDs[n] = ds;
        candDu[n] = du;
        candSize[n] = SPROUT_SCALE + (1 - SPROUT_SCALE) * smoothstep(0, 1, growth);
        candSpecies[n] = planting.speciesIndex;
        candSeed[n] = seed;
        candI[n] = i;
        candJ[n] = j;
        candKey[n] = hash3(seed, i, j, 2) * SCRATCH_CAP + n;
        n++;
      }
    }
  }

  if (n === 0) return emptyTile(ctx, canonicalKey);
  // Lowest rank first. Ranks are hashes of the record and the site, so the order of the
  // records does not matter (the index only breaks ties between equal hashes).
  const order = candKey.subarray(0, n).sort();

  // Sample the ground for the lowest ranks, walking them in rows across the tile: the terrain
  // code is two to three times faster on neighbouring points than on scattered ones.
  const tries = Math.min(n, GROUND_SAMPLE_CAP);
  for (let k = 0; k < tries; k++) {
    const c = (order[k] as number) % SCRATCH_CAP;
    const row = Math.floor((candDu[c] as number) * INV_SAMPLE_ROW_M);
    const col = Math.floor(candDs[c] as number);
    walkKey[k] = (row * 1024 + (row & 1 ? 1023 - col : col)) * SCRATCH_CAP + c;
  }
  walkKey.subarray(0, tries).sort();
  for (let k = 0; k < tries; k++) {
    const c = (walkKey[k] as number) % SCRATCH_CAP;
    const h = groundAndWaterAt(
      ctx,
      baseTs0,
      candDs[c] as number,
      tileU0 + (candDu[c] as number),
      water,
    );
    candH[c] = !Number.isFinite(h) || h <= ctx.waterLevelM || h < water.surfaceM ? Number.NaN : h;
  }

  let count = 0;
  for (let k = 0; k < tries && count < GROVE_TILE_CAP; k++) {
    const c = (order[k] as number) % SCRATCH_CAP;
    const h = candH[c] as number;
    if (Number.isNaN(h)) continue; // under water
    const ds = candDs[c] as number;
    const du = candDu[c] as number;
    const hAttr = hash3(candSeed[c] as number, candI[c] as number, candJ[c] as number, 3);
    const hAttr2 = hash3(candSeed[c] as number, candI[c] as number, candJ[c] as number, 4);
    const base = count * PLANT_INSTANCE_FLOATS;
    outBuf[base + PLANT_FIELD.ds] = ds;
    outBuf[base + PLANT_FIELD.du] = du;
    outBuf[base + PLANT_FIELD.h] = h;
    outBuf[base + PLANT_FIELD.yaw] = (hAttr & 0xffff) * INV_65536 * TWO_PI;
    outBuf[base + PLANT_FIELD.scale] =
      (0.75 + (hAttr >>> 16) * INV_65536 * 0.5) * (candSize[c] as number);
    outBuf[base + PLANT_FIELD.species] = candSpecies[c] as number;
    outBuf[base + PLANT_FIELD.variant] = (hAttr2 >>> 30) & 3;
    outBuf[base + PLANT_FIELD.tint] = (hAttr2 & 0xffff) * INV_65536;
    count++;
  }
  if (count === 0) return emptyTile(ctx, canonicalKey);
  return {
    key: canonicalKey,
    ringKey: ctx.ringKey,
    count,
    instances: outBuf.slice(0, count * PLANT_INSTANCE_FLOATS),
  };
}

/**
 * A wild plant tile with a grove tile laid over it. Returns `wild` itself when the grove tile
 * is empty. Both inputs are rank ordered, and the two are interleaved in proportion, so any
 * prefix of the result is still an evenly thinned subset of both. Capped at `PLANT_TILE_CAP`.
 */
export function withGrovePlants(wild: PlantTile, groves: PlantTile): PlantTile {
  if (!groves || groves.count === 0) return wild;
  const a = wild.count;
  const b = groves.count;
  const total = Math.min(a + b, PLANT_TILE_CAP);
  const instances = new Float32Array(total * PLANT_INSTANCE_FLOATS);
  let ia = 0;
  let ib = 0;
  for (let k = 0; k < total; k++) {
    // Take from whichever list is further behind its share: (ia + 0.5) / a against (ib + 0.5) / b.
    const fromWild = ib >= b || (ia < a && (ia + 0.5) * b <= (ib + 0.5) * a);
    const srcArr = fromWild ? wild.instances : groves.instances;
    const src = (fromWild ? ia++ : ib++) * PLANT_INSTANCE_FLOATS;
    instances.set(srcArr.subarray(src, src + PLANT_INSTANCE_FLOATS), k * PLANT_INSTANCE_FLOATS);
  }
  return { key: wild.key, ringKey: wild.ringKey, count: total, instances };
}
