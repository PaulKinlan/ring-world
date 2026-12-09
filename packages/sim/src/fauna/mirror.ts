// Temporary isolated local mirror matching PR #1286 (`@arcward/worldgen` `fauna/` exports).
// Deleted immediately when PR #1286 (`Closes #1267`) squash-merges onto `origin/main` so `sim-fauna`
// imports `generateFaunaCatalog`, `placeFaunaCell`, and types directly from `@arcward/worldgen`.
import {
  floorMod,
  type Ground,
  type Rgb,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { type EcologyGrid, generateTreeOfLife, type RingContext } from '@arcward/worldgen';

export const FAUNA_CELL_SIZE_M = 512;

export type FaunaBodyPlan = 'grazer' | 'glider' | 'shoaler' | 'burrower' | 'construct';
export type FaunaSurface = 'fur' | 'scale' | 'chitin' | 'feather' | 'ceramic';
export type ActivityCycle = 'diurnal' | 'crepuscular' | 'nocturnal' | 'continuous';

export interface FaunaSpecies {
  readonly id: number;
  readonly speciesKey: string;
  readonly lineageId: number;
  readonly nameSeed: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly surface: FaunaSurface;
  readonly limbCount: 0 | 2 | 4 | 6 | 8;
  readonly bodyLengthM: number;
  readonly shoulderHeightM: number;
  readonly cruiseSpeedMps: number;
  readonly herdSize: readonly [number, number];
  readonly baseRgb: Rgb;
  readonly accentRgb: Rgb;
  readonly activityCycle: ActivityCycle;
  readonly preferredTemp: number;
  readonly preferredMoisture: number;
  readonly seasonPeak: number;
  readonly ecologySpeciesId: string | null;
}

export interface FaunaCatalog {
  readonly ringKey: RingKey;
  readonly strangeness: number;
  readonly gravityG: number;
  readonly gravityScale: number;
  readonly species: readonly FaunaSpecies[];
  readonly landIds: readonly number[];
  readonly seaIds: readonly number[];
  readonly airIds: readonly number[];
  readonly constructIds: readonly number[];
}

export interface HerdTile {
  readonly ringKey: RingKey;
  readonly cellS: number;
  readonly cellU: number;
  readonly herdCount: number;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly speciesId: Uint16Array;
  readonly count: Uint8Array;
  readonly headingRad: Float32Array;
  readonly seed: Uint32Array;
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 374_761_393) +
      Math.imul(b | 0, 668_265_263) +
      Math.imul(c | 0, 2_147_483_647)) >>>
    0;
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function toUnit(h: number): number {
  return (h >>> 0) * (1 / 4_294_967_296);
}

export function generateFaunaCatalogMirror(spec: RingSpec): FaunaCatalog {
  const tree = generateTreeOfLife(spec);
  const { biosphere } = tree;
  const gScale = biosphere.heightScale;
  const basePlans: readonly FaunaBodyPlan[] = [
    'grazer',
    'glider',
    'burrower',
    'shoaler',
    'construct',
  ];
  const species: FaunaSpecies[] = [];
  const landIds: number[] = [];
  const seaIds: number[] = [];
  const airIds: number[] = [];
  const constructIds: number[] = [];

  for (let i = 0; i < basePlans.length; i++) {
    const plan = basePlans[i] as FaunaBodyPlan;
    const sp: FaunaSpecies = {
      id: i,
      speciesKey: `mirror-${plan}`,
      lineageId: i,
      nameSeed: hashU32(Number(BigInt.asUintN(32, spec.seed)), i, 17),
      bodyPlan: plan,
      surface:
        plan === 'glider'
          ? 'feather'
          : plan === 'shoaler'
            ? 'scale'
            : plan === 'construct'
              ? 'ceramic'
              : 'fur',
      limbCount: plan === 'glider' ? 2 : plan === 'shoaler' ? 0 : 4,
      bodyLengthM: plan === 'grazer' ? 2.1 : 1.1,
      shoulderHeightM: (plan === 'grazer' ? 1.4 : 0.6) * gScale,
      cruiseSpeedMps: plan === 'glider' ? 11.5 : 3.2,
      herdSize: plan === 'construct' ? [1, 2] : [4, 9],
      baseRgb: [0.35, 0.3, 0.25],
      accentRgb: [0.45, 0.4, 0.35],
      activityCycle: 'diurnal',
      preferredTemp: 0.5,
      preferredMoisture: 0.5,
      seasonPeak: 0.25,
      ecologySpeciesId: null,
    };
    species.push(sp);
    if (plan === 'shoaler') seaIds.push(i);
    else if (plan === 'glider') airIds.push(i);
    else if (plan === 'construct') constructIds.push(i);
    else landIds.push(i);
  }

  return {
    ringKey: biosphere.ringKey,
    strangeness: biosphere.strangeness,
    gravityG: spec.gravityG,
    gravityScale: gScale,
    species,
    landIds,
    seaIds,
    airIds,
    constructIds,
  };
}

export function placeFaunaCellMirror(
  ctx: RingContext,
  catalog: FaunaCatalog,
  cellS: number,
  cellU: number,
  seasonPhase: number,
  _ecology?: EcologyGrid,
  ground?: Ground,
): HerdTile {
  const cellsAround = Math.max(1, Math.round(ctx.tilesAround0 / 8));
  const wrapS = floorMod(Math.floor(cellS), cellsAround);
  const cU = Math.floor(cellU);
  const originU = cU * FAUNA_CELL_SIZE_M;
  if (originU + FAUNA_CELL_SIZE_M <= -ctx.halfWidthM || originU >= ctx.halfWidthM) {
    return {
      ringKey: ctx.ringKey,
      cellS: wrapS,
      cellU: cU,
      herdCount: 0,
      s: new Float64Array(0),
      u: new Float64Array(0),
      h: new Float32Array(0),
      speciesId: new Uint16Array(0),
      count: new Uint8Array(0),
      headingRad: new Float32Array(0),
      seed: new Uint32Array(0),
    };
  }
  const sArr = new Float64Array(8);
  const uArr = new Float64Array(8);
  const hArr = new Float32Array(8);
  const spArr = new Uint16Array(8);
  const cArr = new Uint8Array(8);
  const hdArr = new Float32Array(8);
  const sdArr = new Uint32Array(8);
  const phaseShift = Number.isFinite(seasonPhase) ? seasonPhase : 0;
  let k = 0;
  const ts0Base = wrapS * (FAUNA_CELL_SIZE_M / TILE_BASE_M);
  for (let i = 0; i < 8; i++) {
    const h0 = hashU32(wrapS >>> 0, cU, i + 1);
    const h1 = hashU32((wrapS >>> 0) + 13, cU ^ 0x9e37, i + 99);
    const ls = 24 + toUnit(h0) * 464;
    const wu = originU + 24 + toUnit(h1) * 464;
    if (Math.abs(wu) >= ctx.halfWidthM - 4) continue;
    const gH = ground
      ? ground.heightAt(ts0Base + Math.floor(ls / TILE_BASE_M), ls % TILE_BASE_M, wu)
      : 20;
    const pool =
      gH < ctx.waterLevelM - 0.5
        ? catalog.seaIds
        : i % 3 === 1
          ? catalog.airIds
          : i % 5 === 4
            ? catalog.constructIds
            : catalog.landIds;
    const spIdx = pool[h0 % pool.length] ?? 0;
    const sp = catalog.species[spIdx] as FaunaSpecies;
    const posH =
      sp.bodyPlan === 'glider'
        ? Math.max(gH, ctx.waterLevelM) + 24
        : sp.bodyPlan === 'shoaler'
          ? Math.min(gH + 1, ctx.waterLevelM - 0.5)
          : gH;
    sArr[k] = ls;
    uArr[k] = wu;
    hArr[k] = posH;
    spArr[k] = spIdx;
    cArr[k] = sp.herdSize[0] + (h1 % (sp.herdSize[1] - sp.herdSize[0] + 1));
    hdArr[k] = ((toUnit(h0 ^ h1) + phaseShift * 0.1) % 1) * Math.PI * 2 - Math.PI;
    sdArr[k] = (h0 ^ h1) | 1;
    k++;
  }
  return {
    ringKey: ctx.ringKey,
    cellS: wrapS,
    cellU: cU,
    herdCount: k,
    s: sArr.slice(0, k),
    u: uArr.slice(0, k),
    h: hArr.slice(0, k),
    speciesId: spArr.slice(0, k),
    count: cArr.slice(0, k),
    headingRad: hdArr.slice(0, k),
    seed: sdArr.slice(0, k),
  };
}
