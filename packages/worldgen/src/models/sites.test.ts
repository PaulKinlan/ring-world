// Tests for model-site placement (task worldgen-model-sites, #1110): determinism, never in
// water or on steep ground, agreement across tile borders and levels, density on all presets.
import {
  type Condition,
  type ModelSite,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { createWater } from '../water/water-at.ts';
import {
  clusterChanceAt,
  MODEL_SITE_CELL_M,
  MODEL_SITE_FOOTPRINT_HALF_M,
  MODEL_SITE_MAX_LEVEL,
  MODEL_SITE_MAX_PER_CLUSTER,
  MODEL_SITE_MAX_SLOPE_TAN,
  MODEL_SITE_MIN_SPACING_M,
  modelSitesFor,
  settlementBeltAt,
} from './sites.ts';

const CONDITIONS: readonly Condition[] = ['pristine', 'weathered', 'failing', 'wrecked'];
const CELL_LEVEL = 5; // a level-5 tile is exactly one placement cell
expect(tileEdgeM(CELL_LEVEL)).toBe(MODEL_SITE_CELL_M);

const specs = new Map<string, RingSpec>();
function specFor(preset: string): RingSpec {
  let spec = specs.get(preset);
  if (!spec) {
    spec = ringSpecFromName(`model-sites-${preset}`, presets[preset]).spec;
    specs.set(preset, spec);
  }
  return spec;
}
const ctxs = new Map<string, RingContext>();
function ctxFor(preset: string, condition?: Condition): RingContext {
  const k = `${preset}:${condition ?? ''}`;
  let ctx = ctxs.get(k);
  if (!ctx) {
    const spec = specFor(preset);
    ctx = ringContext(condition ? { ...spec, condition } : spec);
    ctxs.set(k, ctx);
  }
  return ctx;
}

/** Level-5 tiles spread round the ring and across the middle of it. */
function sampleCells(ctx: RingContext, count: number, uCells = 6): TileKey[] {
  const n = tilesAround(CELL_LEVEL, ctx.spec.circumferenceM);
  const tuMax = Math.min(uCells, Math.ceil(ctx.halfWidthM / MODEL_SITE_CELL_M));
  const out: TileKey[] = [];
  for (let i = 0; i < count; i++) {
    const ts = Math.floor((i * 0.6180339887 * n) % n);
    for (let tu = -tuMax; tu < tuMax; tu++) out.push({ level: CELL_LEVEL, ts, tu });
  }
  return out;
}

/** Level-5 tiles that hold at least one site. */
function populatedCells(ctx: RingContext, want: number): TileKey[] {
  const out: TileKey[] = [];
  for (const key of sampleCells(ctx, 400)) {
    if (modelSitesFor(ctx, key).sites.length > 0) out.push(key);
    if (out.length >= want) break;
  }
  return out;
}

function absS(site: ModelSite): number {
  return site.pos.ts0 * TILE_BASE_M + site.pos.s;
}

function sitesOfChildren(ctx: RingContext, key: TileKey, level: number): ModelSite[] {
  const per = 1 << (key.level - level);
  const out: ModelSite[] = [];
  for (let i = 0; i < per; i++) {
    for (let j = 0; j < per; j++) {
      out.push(...modelSitesFor(ctx, { level, ts: key.ts * per + i, tu: key.tu * per + j }).sites);
    }
  }
  return out;
}

function sortSites(sites: ModelSite[]): ModelSite[] {
  return [...sites].sort((a, b) => a.seed - b.seed || absS(a) - absS(b));
}

describe('modelSitesFor', () => {
  const great = () => ctxFor('great', 'wrecked');

  it('finds populated cells to test against', () => {
    expect(populatedCells(great(), 20).length).toBe(20);
  });

  it('is deterministic: a fresh context gives identical sites', () => {
    const a = great();
    const b = ringContext({ ...specFor('great'), condition: 'wrecked' });
    for (const key of populatedCells(a, 20)) {
      expect(modelSitesFor(b, key)).toEqual(modelSitesFor(a, key));
    }
  });

  it('wraps along the ring: ts and ts + tilesAround agree', () => {
    const ctx = great();
    const n = tilesAround(CELL_LEVEL, ctx.spec.circumferenceM);
    for (const key of populatedCells(ctx, 5)) {
      const wrapped = modelSitesFor(ctx, { ...key, ts: key.ts + n });
      const below = modelSitesFor(ctx, { ...key, ts: key.ts - n });
      expect(wrapped).toEqual(modelSitesFor(ctx, key));
      expect(below).toEqual(modelSitesFor(ctx, key));
    }
  });

  it('agrees across tile borders: children at every level hold exactly the parent sites', () => {
    const ctx = great();
    for (const key of populatedCells(ctx, 12)) {
      const parent = sortSites(modelSitesFor(ctx, key).sites);
      for (const level of [4, 3, 2, 0]) {
        expect(sortSites(sitesOfChildren(ctx, key, level))).toEqual(parent);
      }
    }
  });

  it('agrees upward: a level-7 tile holds exactly its 16 cells', () => {
    const ctx = great();
    for (const key of populatedCells(ctx, 3)) {
      const up: TileKey = { level: 7, ts: key.ts >> 2, tu: key.tu >> 2 };
      const big = sortSites(modelSitesFor(ctx, up).sites);
      expect(big).toEqual(sortSites(sitesOfChildren(ctx, up, CELL_LEVEL)));
    }
  });

  it('keeps every site inside its tile, normalised, with valid fields', () => {
    for (const preset of Object.keys(presets)) {
      const ctx = ctxFor(preset, 'wrecked');
      for (const key of sampleCells(ctx, 40)) {
        const edge = tileEdgeM(key.level);
        const { key: outKey, sites } = modelSitesFor(ctx, key);
        expect(outKey).toEqual(key);
        for (const site of sites) {
          const s = absS(site);
          expect(s).toBeGreaterThanOrEqual(key.ts * edge);
          expect(s).toBeLessThan((key.ts + 1) * edge);
          expect(site.pos.u).toBeGreaterThanOrEqual(key.tu * edge);
          expect(site.pos.u).toBeLessThan((key.tu + 1) * edge);
          expect(site.pos.s).toBeGreaterThanOrEqual(0);
          expect(site.pos.s).toBeLessThan(TILE_BASE_M);
          expect(Number.isInteger(site.pos.ts0)).toBe(true);
          expect(Number.isFinite(site.pos.h)).toBe(true);
          expect(['ruin', 'station', 'prop']).toContain(site.modelKind);
          expect(site.yawRad).toBeGreaterThanOrEqual(0);
          expect(site.yawRad).toBeLessThan(2 * Math.PI);
          expect(site.scale).toBeGreaterThanOrEqual(0.7);
          expect(site.scale).toBeLessThanOrEqual(1.4);
          expect(Number.isInteger(site.seed)).toBe(true);
          expect(site.seed).toBeGreaterThanOrEqual(0);
          expect(site.seed).toBeLessThan(2 ** 32);
        }
      }
    }
  });

  it('never stands in water, below the sea or on slopes over 25 degrees', () => {
    let checked = 0;
    for (const preset of Object.keys(presets)) {
      const ctx = ctxFor(preset, 'wrecked');
      const water = createWater(ctx);
      const f = MODEL_SITE_FOOTPRINT_HALF_M;
      for (const key of sampleCells(ctx, 60)) {
        for (const site of modelSitesFor(ctx, key).sites) {
          const { ts0, s, u, h } = site.pos;
          expect(h).toBe(heightAt(ctx, ts0, s, u));
          expect(h).toBeGreaterThan(ctx.waterLevelM);
          for (const [ds, du] of [
            [0, 0],
            [f, 0],
            [-f, 0],
            [0, f],
            [0, -f],
          ] as const) {
            expect(water.waterAt(ts0, s + ds, u + du).kind).toBe('none');
          }
          const gs = (heightAt(ctx, ts0, s + f, u) - heightAt(ctx, ts0, s - f, u)) / (2 * f);
          const gu = (heightAt(ctx, ts0, s, u + f) - heightAt(ctx, ts0, s, u - f)) / (2 * f);
          expect(Math.sqrt(gs * gs + gu * gu)).toBeLessThanOrEqual(MODEL_SITE_MAX_SLOPE_TAN);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('keeps a cluster to its cell, at most 8 sites, at least 24 m apart', () => {
    const ctx = great();
    for (const key of populatedCells(ctx, 30)) {
      const { sites } = modelSitesFor(ctx, key);
      expect(sites.length).toBeLessThanOrEqual(MODEL_SITE_MAX_PER_CLUSTER);
      for (let i = 0; i < sites.length; i++) {
        for (let j = i + 1; j < sites.length; j++) {
          const a = sites[i] as ModelSite;
          const b = sites[j] as ModelSite;
          const ds = absS(a) - absS(b);
          const du = a.pos.u - b.pos.u;
          expect(Math.sqrt(ds * ds + du * du)).toBeGreaterThanOrEqual(MODEL_SITE_MIN_SPACING_M);
        }
      }
    }
  });

  it('stays sparse on every preset and condition: most tiles hold nothing', () => {
    for (const preset of Object.keys(presets)) {
      for (const condition of CONDITIONS) {
        const ctx = ctxFor(preset, condition);
        const cells = sampleCells(ctx, 40, 4);
        let sites = 0;
        let occupied = 0;
        for (const key of cells) {
          const n = modelSitesFor(ctx, key).sites.length;
          sites += n;
          if (n > 0) occupied++;
        }
        // Even the densest ring leaves most 2 km cells empty, so most 256 m tiles are too.
        expect(occupied / cells.length, `${preset} ${condition}`).toBeLessThan(0.6);
        expect(sites / cells.length, `${preset} ${condition}`).toBeLessThan(3);
      }
    }
  });

  it('is denser on failing and wrecked rings than on pristine and weathered ones', () => {
    for (const preset of ['great', 'orbital', 'small', 'bishop']) {
      const count = (condition: Condition) => {
        const ctx = ctxFor(preset, condition);
        let n = 0;
        for (const key of sampleCells(ctx, 60, 4)) n += modelSitesFor(ctx, key).sites.length;
        return n;
      };
      const pristine = count('pristine');
      const weathered = count('weathered');
      const failing = count('failing');
      const wrecked = count('wrecked');
      expect(weathered, preset).toBeGreaterThan(pristine);
      expect(failing, preset).toBeGreaterThan(2 * weathered);
      expect(wrecked, preset).toBeGreaterThan(failing);
    }
  });

  it('concentrates failing and wrecked rings in their old settlement belts', () => {
    for (const condition of CONDITIONS) {
      const ctx = ctxFor('great', condition);
      const cells = tilesAround(CELL_LEVEL, ctx.spec.circumferenceM);
      let inBelt = 0;
      let inBeltN = 0;
      let outBelt = 0;
      let outBeltN = 0;
      for (let i = 0; i < 3000; i++) {
        const cs = Math.floor((i * 0.6180339887 * cells) % cells);
        const belt = settlementBeltAt(ctx, (cs + 0.5) * MODEL_SITE_CELL_M);
        const p = clusterChanceAt(ctx, cs, (i % 4) - 2);
        if (belt === 1) {
          inBelt += p;
          inBeltN++;
        } else if (belt === 0) {
          outBelt += p;
          outBeltN++;
        }
      }
      expect(inBeltN).toBeGreaterThan(100);
      expect(outBeltN).toBeGreaterThan(100);
      const ratio = inBelt / inBeltN / (outBelt / outBeltN);
      if (condition === 'failing' || condition === 'wrecked') {
        expect(ratio, condition).toBeGreaterThan(4);
      } else {
        expect(ratio, condition).toBeLessThan(2.5);
      }
    }
  });

  it('puts nothing past the rim and nothing in tiles outside the ring', () => {
    const ctx = ctxFor('small', 'wrecked');
    const edgeTu = Math.ceil(ctx.halfWidthM / MODEL_SITE_CELL_M) + 1;
    expect(modelSitesFor(ctx, { level: CELL_LEVEL, ts: 0, tu: edgeTu }).sites).toEqual([]);
    expect(modelSitesFor(ctx, { level: CELL_LEVEL, ts: 0, tu: -edgeTu - 1 }).sites).toEqual([]);
    expect(clusterChanceAt(ctx, 0, edgeTu)).toBe(0);
  });

  it('refuses levels it does not handle and non-integer tiles', () => {
    const ctx = great();
    expect(() => modelSitesFor(ctx, { level: MODEL_SITE_MAX_LEVEL + 1, ts: 0, tu: 0 })).toThrow(
      RangeError,
    );
    expect(() => modelSitesFor(ctx, { level: -1, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => modelSitesFor(ctx, { level: 2, ts: 0.5, tu: 0 })).toThrow(RangeError);
    expect(() => modelSitesFor(ctx, null as unknown as TileKey)).toThrow(RangeError);
  });

  it('guards prototype condition keys, non-finite belt/chance inputs, unwrapped cs, and degenerate RingContext (#1858)', () => {
    const ctx = ctxFor('small', 'wrecked');

    // 1. Non-finite or extreme sAbs / cs / cu never emit NaN.
    expect(settlementBeltAt(ctx, Number.NaN)).toBe(0);
    expect(settlementBeltAt(ctx, Number.POSITIVE_INFINITY)).toBe(0);
    const extBelt = settlementBeltAt(ctx, 1e308);
    expect(Number.isFinite(extBelt)).toBe(true);
    expect(extBelt).toBeGreaterThanOrEqual(0);
    expect(extBelt).toBeLessThanOrEqual(1);

    expect(clusterChanceAt(ctx, Number.NaN, 0)).toBe(0);
    expect(clusterChanceAt(ctx, 0, Number.NaN)).toBe(0);
    expect(clusterChanceAt(ctx, 0, Number.POSITIVE_INFINITY)).toBe(0);
    const cells = tilesAround(CELL_LEVEL, ctx.spec.circumferenceM);
    expect(clusterChanceAt(ctx, -1, 0)).toBe(clusterChanceAt(ctx, cells - 1, 0));
    expect(Number.isFinite(clusterChanceAt(ctx, 1e308, 0))).toBe(true);

    // 2. Prototype condition key ('toString') falls back to 'weathered' instead of poisoning clusterChanceAt with NaN.
    const protoCtx = {
      ...ctx,
      spec: { ...ctx.spec, condition: 'toString' as unknown as Condition },
    };
    const pProto = clusterChanceAt(protoCtx, 0, 0);
    expect(Number.isFinite(pProto)).toBe(true);
    expect(pProto).toBeGreaterThanOrEqual(0);

    // 3. Degenerate RingContext dimensions return empty sites safely without NaN.
    const badCtx = {
      ...ctx,
      halfWidthM: 0,
      invHalfWidthM: Number.POSITIVE_INFINITY,
      spec: { ...ctx.spec, circumferenceM: 0 },
    };
    expect(settlementBeltAt(badCtx, 100)).toBe(0);
    expect(clusterChanceAt(badCtx, 0, 0)).toBe(0);
    const res = modelSitesFor(badCtx, { level: CELL_LEVEL, ts: 5, tu: 0 });
    expect(res.sites).toEqual([]);
    expect(Number.isFinite(res.key.ts)).toBe(true);
  });

  it('guards nullish/array ctx and TileKey and eliminates -0 in modelSitesFor keys', () => {
    const ctx = ctxFor('small', 'weathered');
    expect(() => modelSitesFor(ctx, [] as unknown as TileKey)).toThrow(RangeError);
    expect(settlementBeltAt(null as unknown as RingContext, 100)).toBe(0);
    expect(settlementBeltAt([] as unknown as RingContext, 100)).toBe(0);
    expect(clusterChanceAt(null as unknown as RingContext, 0, 0)).toBe(0);
    expect(clusterChanceAt([] as unknown as RingContext, 0, 0)).toBe(0);

    const negZeroRes = modelSitesFor(ctx, { level: CELL_LEVEL, ts: 0, tu: -0 });
    expect(Object.is(negZeroRes.key.ts, 0)).toBe(true);
    expect(Object.is(negZeroRes.key.tu, 0)).toBe(true);

    const emptyCtxRes = modelSitesFor(null as unknown as RingContext, {
      level: CELL_LEVEL,
      ts: 1,
      tu: -0,
    });
    expect(emptyCtxRes.sites).toEqual([]);
    expect(Object.is(emptyCtxRes.key.ts, 0)).toBe(true);
    expect(Object.is(emptyCtxRes.key.tu, 0)).toBe(true);
  });
});
