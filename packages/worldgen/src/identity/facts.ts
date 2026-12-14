// Facts for a ring identity (#5980), measured on a fixed lattice whose jitter comes from a
// versioned seed domain. The lattice depends only on the spec: never on the camera, sampling
// order or worker schedule. Aggregation is order-free (counts and sorted percentiles).
import {
  floorMod,
  fromAbsS,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
  type WaterKind,
} from '@arcward/core';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  ringContext,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import { generateTreeOfLife } from '../life/tree-of-life/assemblage.ts';
import { generateRingHistory } from '../lore/history.ts';
import { modelSitesFor } from '../models/sites.ts';
import { heightAt } from '../terrain/layers.ts';
import { createWater } from '../water/water-at.ts';
import { RING_IDENTITY_VERSION, type RingFacts } from './types.ts';

const LATTICE_S = 24;
const LATTICE_U = 7;
const SITE_TILES = 8;
const TILE_LEVEL = 6;
const TILE_M = 4_096;
const SHALLOW_M = 3;
const NEAR_WATER_M = 30;

/** One lattice sample: what water stands there, how deep, and the ground height. */
interface IdentitySample {
  readonly kind: WaterKind;
  readonly depthM: number;
  readonly groundM: number;
  /** Dominant province style at the sample (the ecology the generator chose there). */
  readonly styleId: string;
}

function share(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 1000) / 1000 : 0;
}

/** Summarises samples in any order to the same water and terrain facts. */
export function summariseSamples(samples: readonly IdentitySample[]): {
  seaShare: number;
  lakeShare: number;
  riverShare: number;
  dryShare: number;
  shallowWaterShare: number;
  reliefM: number;
  topStyles: string[];
} {
  let sea = 0;
  let lake = 0;
  let river = 0;
  let dry = 0;
  let shallow = 0;
  const dryHeights: number[] = [];
  const styles = new Map<string, number>();
  for (const x of samples) {
    styles.set(x.styleId, (styles.get(x.styleId) ?? 0) + 1);
    if (x.kind === 'sea') sea++;
    else if (x.kind === 'lake') lake++;
    else if (x.kind === 'river' || x.kind === 'stream') river++;
    else {
      dry++;
      if (Number.isFinite(x.groundM)) dryHeights.push(x.groundM);
    }
    if ((x.kind === 'sea' || x.kind === 'lake') && x.depthM < SHALLOW_M) shallow++;
  }
  dryHeights.sort((a, b) => a - b);
  const pick = (q: number): number => dryHeights[Math.floor(q * (dryHeights.length - 1))] ?? 0;
  const n = samples.length;
  return {
    seaShare: share(sea, n),
    lakeShare: share(lake, n),
    riverShare: share(river, n),
    dryShare: share(dry, n),
    shallowWaterShare: share(shallow, sea + lake),
    reliefM: dryHeights.length > 1 ? Math.round(pick(0.9) - pick(0.1)) : 0,
    topStyles: [...styles.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, 3)
      .map(([id]) => id),
  };
}

/** The lattice samples for `ctx`, in lattice order (the order does not matter to the facts). */
export function sampleIdentityLattice(ctx: RingContext): IdentitySample[] {
  const spec = ctx.spec;
  const C = spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const rng = new Pcg32(deriveSeed(spec.seed, 'identity', `v${RING_IDENTITY_VERSION}`, 'lattice'));
  const water = createWater(ctx);
  const blend = createProvinceBlend();
  const out: IdentitySample[] = [];
  for (let i = 0; i < LATTICE_S; i++) {
    for (let k = 0; k < LATTICE_U; k++) {
      const absS = floorMod(((i + rng.nextFloat()) / LATTICE_S) * C, C);
      const u = (((k + rng.nextFloat()) / LATTICE_U) * 2 - 1) * halfW * 0.92;
      const p = fromAbsS(absS, C, u, 0);
      const w = water.waterAt(p.ts0, p.s, p.u);
      sampleProvinceInto(ctx, Math.min(0.999_999_999, absS / C), u * ctx.invHalfWidthM, blend);
      const styleId = ctx.provinceStyles[blend.dominantIndex]?.data.id ?? 'unknown';
      out.push({
        kind: w.kind,
        depthM: w.depthM,
        groundM: heightAt(ctx, p.ts0, p.s, p.u),
        styleId,
      });
    }
  }
  return out;
}

function siteFacts(ctx: RingContext): { built: number; byWater: number; tiles: number } {
  const spec = ctx.spec;
  const C = spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const rng = new Pcg32(deriveSeed(spec.seed, 'identity', `v${RING_IDENTITY_VERSION}`, 'tiles'));
  const water = createWater(ctx);
  const nAround = Math.max(1, tilesAround(TILE_LEVEL, C));
  const seen = new Set<string>();
  let built = 0;
  let byWater = 0;
  for (let k = 0; k < SITE_TILES; k++) {
    const absS = ((k + rng.nextFloat()) / SITE_TILES) * C;
    const u = (rng.nextFloat() * 2 - 1) * halfW * 0.6;
    const ts = floorMod(Math.floor(absS / TILE_M), nAround);
    const tu = Math.floor(u / TILE_M);
    const key = `${ts}:${tu}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const site of modelSitesFor(ctx, { level: TILE_LEVEL, ts, tu }).sites) {
      if (site.modelKind !== 'ruin' && site.modelKind !== 'station') continue;
      built++;
      const s0 = site.pos.ts0 * TILE_BASE_M + site.pos.s;
      for (const [ds, du] of [
        [NEAR_WATER_M, 0],
        [-NEAR_WATER_M, 0],
        [0, NEAR_WATER_M],
        [0, -NEAR_WATER_M],
      ] as const) {
        const p = fromAbsS(floorMod(s0 + ds, C), C, site.pos.u + du, 0);
        const kind = water.waterAt(p.ts0, p.s, p.u).kind;
        if (kind === 'sea' || kind === 'lake') {
          byWater++;
          break;
        }
      }
    }
  }
  return { built, byWater, tiles: seen.size };
}

/**
 * Distance (metres) from the ring origin to the nearest dry ground on a fixed probe spiral
 * (rings of 8 probes every 150 m out to 3 km, then every 1 km out to 20 km), or `-1` when there
 * is none: how reliable a dry landing near the default arrival is.
 */
function landingDistanceM(ctx: RingContext): number {
  const C = ctx.spec.circumferenceM;
  const water = createWater(ctx);
  const d = Math.SQRT1_2;
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0],
    [d, d],
    [0, 1],
    [-d, d],
    [-1, 0],
    [-d, -d],
    [0, -1],
    [d, -d],
  ];
  for (let r = 0; r <= 20_000; r += r < 3_000 ? 150 : 1_000) {
    for (const [ds, du] of r === 0 ? [[0, 0] as const] : dirs) {
      const u = du * r;
      if (Math.abs(u) > ctx.halfWidthM * 0.92) continue;
      const p = fromAbsS(floorMod(ds * r, C), C, u, 0);
      const kind = water.waterAt(p.ts0, p.s, p.u).kind;
      if (kind === 'none' || kind === 'groundwater') return r;
    }
  }
  return -1;
}

function canopyLayersOf(sizes: readonly (readonly [number, number])[]): number {
  let ground = false;
  let shrub = false;
  let canopy = false;
  for (const [lo, hi] of sizes) {
    const mid = ((lo ?? 0) + (hi ?? 0)) * 0.5;
    if (mid < 1) ground = true;
    else if (mid <= 4) shrub = true;
    else canopy = true;
  }
  return Number(ground) + Number(shrub) + Number(canopy);
}

/** Measures the facts an identity is built from. Pure: same spec, same facts. */
export function measureRingFacts(spec: RingSpec): RingFacts {
  const ctx = ringContext(spec);
  const lattice = summariseSamples(sampleIdentityLattice(ctx));
  const history = generateRingHistory(spec);
  const tree = generateTreeOfLife(spec);
  const sites = siteFacts(ctx);
  let flora = 0;
  let fauna = 0;
  let drifters = 0;
  let pollinators = 0;
  let herbivores = 0;
  const floraSizes: (readonly [number, number])[] = [];
  for (const sp of tree.species) {
    if (sp.kingdom === 'flora') {
      flora++;
      floraSizes.push(sp.sizeRangeM);
    } else if (sp.kingdom === 'drifters') drifters++;
    else fauna++;
    if (sp.role === 'pollinator') pollinators++;
    if (sp.role === 'grazer' || sp.role === 'browser') herbivores++;
  }
  return {
    samples: LATTICE_S * LATTICE_U,
    ...lattice,
    landingM: landingDistanceM(ctx),
    generator: spec.generator ?? 'ring-v1',
    condition: spec.condition,
    historyKinds: history.events.map((e) => e.kind),
    builderStyle: history.styleFamily,
    ageBillionsY: history.ageBillionsY,
    floraSpecies: flora,
    faunaSpecies: fauna,
    drifterSpecies: drifters,
    pollinators,
    herbivores,
    canopyLayers: canopyLayersOf(floraSizes),
    strangeness: Math.round(tree.biosphere.strangeness * 1000) / 1000,
    aquaticFraction: Math.round(tree.biosphere.aquaticFraction * 1000) / 1000,
    builtSites: sites.built,
    builtSitesByWater: sites.byWater,
    sampledTiles: sites.tiles,
    lightKind: spec.light.kind,
    duskResponse: tree.biosphere.duskResponse,
    starLuminosity: spec.star.luminositySun,
  };
}
