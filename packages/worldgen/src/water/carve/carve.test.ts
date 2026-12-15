// Carving the ground to the water, and waterAt (task worldgen-water-carve, step 1).
import {
  floorMod,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  WATER_KIND_IDS,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised, evalHeightNormalised, heightAt } from '../../terrain/layers.ts';
import { generateTile, generateTileTs } from '../../terrain/tile.ts';
import { createFineCarveGrid, gatherFineCarves } from '../fine/carve.ts';
import { provinceIdAt } from '../network/province.ts';
import { latticeCellM } from '../network/tree.ts';
import { createWater } from '../water-at.ts';
import {
  bankPlateauM,
  clearProvinceCarveCache,
  type ProvinceCarve,
  prepareProvince,
  provinceCarve,
  SEG_DRY,
  SEG_FADE_IN,
  SEG_FADE_OUT,
} from './prepare.ts';
import { gullyDepth } from './streams.ts';
import {
  carveInSet,
  carvePoint,
  createCarveSet,
  emptyWaterInfo,
  gatherRegion,
  resetPointCache,
} from './valley.ts';

function ctxFor(name: string, preset: string): RingContext {
  return ringContext(ringSpecFromName(name, presets[preset]).spec);
}

interface Place {
  ts0: number;
  s: number;
  u: number;
}

function placeOf(ctx: RingContext, p: ProvinceCarve, rs: number, ru: number): Place {
  const sAbs = floorMod(p.originS + rs, ctx.spec.circumferenceM);
  const ts0 = Math.floor(sAbs / 64);
  return { ts0, s: sAbs - ts0 * 64, u: p.originU + ru };
}

/** A point on segment k's meandering centre line at t, pushed `side` metres across it. */
function onSegment(p: ProvinceCarve, k: number, t: number, side: number): [number, number] {
  const ax = p.ax[k] as number;
  const ay = p.ay[k] as number;
  const dx = (p.bx[k] as number) - ax;
  const dy = (p.by[k] as number) - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  const nx = -dy / len;
  const ny = dx / len;
  const w = t * (1 - t);
  const mean = (p.m1[k] as number) * 4 * w + (p.m2[k] as number) * 10.392 * w * (1 - 2 * t);
  return [ax + dx * t + nx * (mean + side), ay + dy * t + ny * (mean + side)];
}

/** The segment leaving the cell whose centre is (x, y), if any. */
function segmentsByStart(p: ProvinceCarve): Map<string, number> {
  const m = new Map<string, number>();
  for (let k = 0; k < p.count; k++) {
    if (((p.flags[k] as number) & SEG_FADE_IN) !== 0) continue;
    m.set(`${p.ax[k]},${p.ay[k]}`, k);
  }
  return m;
}

const CASES: [string, string][] = [
  ['amber-reach', 'small'],
  ['tidewater', 'small'],
  ['lantern-hollow', 'bishop'],
];

function provinceOf(ctx: RingContext): ProvinceCarve {
  const id = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
  return provinceCarve(ctx, id);
}

describe('carving to the rivers', () => {
  it('along 1,000 river paths the surface never rises downstream, and the channel is wet', () => {
    let paths = 0;
    let wet = 0;
    let samples = 0;
    const aligned: number[] = [];
    for (const [name, preset] of CASES) {
      const ctx = ctxFor(name, preset);
      const p = provinceOf(ctx);
      const water = createWater(ctx);
      const byStart = segmentsByStart(p);
      const rng = new Pcg32(seedFromName(`carve-paths-${name}`));
      const starts: number[] = [];
      for (let k = 0; k < p.count; k++)
        if (((p.flags[k] as number) & SEG_FADE_IN) === 0) starts.push(k);
      expect(starts.length).toBeGreaterThan(10);
      for (let n = 0; n < 340 && paths < 1000; n++, paths++) {
        let k = starts[rng.nextU32() % starts.length] as number;
        let last = Number.POSITIVE_INFINITY;

        for (let step = 0; step < 40 && k >= 0; step++) {
          const flags = p.flags[k] as number;
          for (let i = 0; i < 6; i++) {
            const t = i / 6;
            const [rs, ru] = onSegment(p, k, t, 0);
            const at = placeOf(ctx, p, rs, ru);
            const w = water.waterAt(at.ts0, at.s, at.u);
            if (w.kind === 'river' || w.kind === 'stream') {
              expect(w.surfaceM).toBeLessThanOrEqual(last + 1e-9);
              last = w.surfaceM;
              expect(w.depthM).toBeGreaterThan(0);
              // Flow runs along the meandering centre line, not across a bend.
              const sp = Math.hypot(w.flowS, w.flowU);
              if (sp > 0 && i > 0) {
                const [s0, u0] = onSegment(p, k, t - 0.002, 0);
                const [s1, u1] = onSegment(p, k, t + 0.002, 0);
                const tl = Math.hypot(s1 - s0, u1 - u0);
                const dot = (w.flowS * (s1 - s0) + w.flowU * (u1 - u0)) / (sp * tl);
                if (w.kind === 'river' || w.kind === 'stream') aligned.push(dot);
              }
            }
            const fading = (flags & (SEG_FADE_IN | SEG_FADE_OUT)) !== 0;
            if ((flags & SEG_DRY) === 0 && !fading) {
              samples++;
              if (w.kind !== 'none') wet++;
            }
          }
          k = byStart.get(`${p.bx[k]},${p.by[k]}`) ?? -1;
        }
      }
    }
    console.log(`[water] ${paths} paths, ${samples} centre-line samples, ${wet} wet`);
    aligned.sort((a, b) => a - b);
    // Where two reaches meet, the other reach's flow can win; nearly all follow their own.
    expect(aligned[Math.floor(aligned.length * 0.02)] as number).toBeGreaterThan(0.999);
    expect(paths).toBe(1000);
    // A few centre-line samples fall where another valley or lake already claims the ground.
    expect(wet / samples).toBeGreaterThan(0.9);
  });

  it('a reach stays wet into the lake or sea it runs into, and out of the lake it leaves', () => {
    let samples = 0;
    let wet = 0;
    for (const [name, preset] of CASES) {
      const ctx = ctxFor(name, preset);
      const p = provinceOf(ctx);
      const water = createWater(ctx);
      for (let k = 0; k < p.count; k++) {
        const flags = p.flags[k] as number;
        if ((flags & SEG_DRY) !== 0 || (flags & (SEG_FADE_IN | SEG_FADE_OUT)) === 0) continue;
        for (let i = 0; i <= 20; i++) {
          const [rs, ru] = onSegment(p, k, i / 20, 0);
          const at = placeOf(ctx, p, rs, ru);
          samples++;
          if (water.waterAt(at.ts0, at.s, at.u).kind !== 'none') wet++;
        }
      }
    }
    console.log(`[water] fading reaches: ${samples} centre-line samples, ${wet} wet`);
    expect(samples).toBeGreaterThan(100);
    expect(wet / samples).toBeGreaterThan(0.97);
  });

  it('banks beside a channel are dry, stand above its water, and can be climbed', () => {
    let checked = 0;
    let steepest = 0;
    for (const [name, preset] of CASES) {
      const ctx = ctxFor(name, preset);
      const p = provinceOf(ctx);
      const water = createWater(ctx);
      for (let k = 0; k < p.count; k++) {
        if (((p.flags[k] as number) & (SEG_FADE_IN | SEG_FADE_OUT | SEG_DRY)) !== 0) continue;
        const t = 0.5;
        const hw = ((p.ha[k] as number) + (p.hb[k] as number)) / 2;
        const S = ((p.sa[k] as number) + (p.sb[k] as number)) / 2;
        for (const side of [-1, 1]) {
          const [rs, ru] = onSegment(p, k, t, side * (hw + Math.min(0.5, bankPlateauM(hw))));
          const at = placeOf(ctx, p, rs, ru);
          const w = water.waterAt(at.ts0, at.s, at.u);
          // Another channel or a lake may run here; skip those places.
          if (w.kind === 'lake' || w.kind === 'sea') continue;
          if (w.kind !== 'none' && w.surfaceM !== S) continue;
          expect(w.kind, `bank of segment ${k} in ${name}`).toBe('none');
          expect(heightAt(ctx, at.ts0, at.s, at.u)).toBeGreaterThan(S);
          // ...and walkable from the water: no step up the inner face steeper than 45 degrees.
          let prev = Number.NaN;
          for (let x = -0.2; x <= 0.6; x += 0.1) {
            const [bs, bu] = onSegment(p, k, t, side * (hw + x));
            const b = placeOf(ctx, p, bs, bu);
            const h = heightAt(ctx, b.ts0, b.s, b.u);
            if (!Number.isNaN(prev)) steepest = Math.max(steepest, (h - prev) / 0.1);
            prev = h;
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
    console.log(`[water] steepest inner bank: ${steepest.toFixed(3)} m per m`);
    expect(steepest).toBeLessThan(1);
  });

  it('lake floors lie below the lake level, and waterAt says lake there', () => {
    let lakes = 0;
    for (const [name, preset] of CASES) {
      const ctx = ctxFor(name, preset);
      const p = provinceOf(ctx);
      const water = createWater(ctx);
      for (let c = 0; c < p.nx * p.ny; c++) {
        const li = p.lakeIndex[c] as number;
        if (li === 0xffff) continue;
        const rs = ((c % p.nx) + 0.5) * p.cellM;
        const ru = (Math.floor(c / p.nx) + 0.5) * p.cellM;
        const at = placeOf(ctx, p, rs, ru);
        const level = p.lakeLevel[li] as number;
        expect(heightAt(ctx, at.ts0, at.s, at.u)).toBeLessThan(level);
        const w = water.waterAt(at.ts0, at.s, at.u);
        if ((p.lakeDry[li] as number) === 0 && w.kind !== 'river' && w.kind !== 'stream') {
          expect(w.kind).toBe('lake');
          expect(w.surfaceM).toBe(level);
        }
        lakes++;
      }
    }
    expect(lakes).toBeGreaterThan(10);
  });

  it('leaves the ground unchanged to the last bit away from water', () => {
    const ctx = ctxFor('amber-reach', 'small');
    const p = provinceOf(ctx);
    const rng = new Pcg32(seedFromName('carve-far'));
    let same = 0;
    let n = 0;
    for (let i = 0; i < 4000; i++) {
      const rs = (rng.nextU32() / 2 ** 32) * p.nx * p.cellM;
      const ru = (rng.nextU32() / 2 ** 32) * p.ny * p.cellM;
      const at = placeOf(ctx, p, rs, ru);
      if (Math.abs(at.u) > ctx.halfWidthM) continue;
      if (provinceIdAt(ctx, at.ts0, at.s, at.u) !== p.provinceId) continue;
      // Far from every segment of every province near here (each bucket is empty)?
      const ci = Math.floor(rs / p.cellM);
      const cj = Math.floor(ru / p.cellM);
      const cell = cj * p.nx + ci;
      if ((p.bucketStart[cell + 1] as number) !== (p.bucketStart[cell] as number)) continue;
      if ((p.lakeNear[cell] as number) !== 0) continue;
      const fx = rs / p.cellM - ci;
      const fy = ru / p.cellM - cj;
      // Keep to the middle of the cell, clear of lakes next door and other provinces.
      if (fx < 0.3 || fx > 0.7 || fy < 0.3 || fy > 0.7) continue;
      n++;
      const base = evalBaseHeightNormalised(ctx, at.ts0, at.s, at.u, 6);
      const carved = evalHeightNormalised(ctx, at.ts0, at.s, at.u, 6);
      if (Object.is(base, carved)) same++;
    }
    expect(n).toBeGreaterThan(100);
    expect(same).toBe(n);
  });

  it('gathers the province a place is in, and every neighbour whose water can reach it', () => {
    for (const [name, preset] of CASES) {
      const ctx = ctxFor(name, preset);
      const rng = new Pcg32(seedFromName(`carve-gather-${name}`));
      const set = createCarveSet();
      const G = latticeCellM(ctx);
      // Few places: each new one builds the networks of the provinces around it.
      for (let i = 0; i < 12; i++) {
        const ts0 = rng.nextU32() % ctx.tilesAround0;
        const s = (rng.nextU32() / 2 ** 32) * 64;
        const u = ((rng.nextU32() / 2 ** 32) * 2 - 1) * ctx.halfWidthM;
        gatherRegion(
          ctx,
          ts0 * 64 + 32,
          32,
          Math.floor(u / 64) * 64,
          Math.floor(u / 64) * 64 + 64,
          set,
        );
        const ids = set.provinces.map((p) => p.provinceId);
        expect(ids).toContain(provinceIdAt(ctx, ts0, s, u));
        // Places up to the gather radius away (in the region's own block or outside it).
        for (const [ds, du] of [
          [G * 0.9, 0],
          [-G * 0.9, 0],
          [0, G * 0.9],
          [0, -G * 0.9],
        ] as const) {
          const uu = Math.max(-ctx.halfWidthM, Math.min(ctx.halfWidthM, u + du));
          const owner = provinceIdAt(ctx, ts0, s + ds, uu);
          if (owner !== provinceIdAt(ctx, ts0, s, u)) {
            // Its region is within G of the block, so its water may reach here.
            expect(ids, `${name} ${ts0}/${s}/${u}`).toContain(owner);
          }
        }
      }
      clearProvinceCarveCache(ctx);
    }
  });

  it("fills a tile's water arrays to agree with waterAt at every sample", () => {
    let tested = 0;
    for (const [name, preset] of CASES) {
      const ctx = ctxFor(name, preset);
      const p = provinceOf(ctx);
      const water = createWater(ctx);
      // A level-0 tile across a river's centre line.
      // The widest reach that carries water (narrow streams can fall between 1 m samples).
      let k = -1;
      for (let i = 0; i < p.count; i++) {
        if (((p.flags[i] as number) & (SEG_DRY | SEG_FADE_IN | SEG_FADE_OUT)) !== 0) continue;
        if (k < 0 || (p.ha[i] as number) > (p.ha[k] as number)) k = i;
      }
      if (k < 0) continue; // a dry province: nothing to compare
      tested++;
      const [rs, ru] = onSegment(p, k, 0.5, 0);
      const at = placeOf(ctx, p, rs, ru);
      const key = { level: 0, ts: at.ts0, tu: Math.floor(at.u / 64) };
      const tile = generateTile(ctx, key);
      expect(tile.waterKind, `${name}: tile has water`).toBeDefined();
      let wetCount = 0;
      for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
        for (let vx = 0; vx < TILE_MATERIAL_SAMPLES; vx++) {
          const m = vy * TILE_MATERIAL_SAMPLES + vx;
          const u = key.tu * TILE_QUADS + vy;
          const w = water.waterAt(key.ts, vx, u);
          const kind = tile.waterKind?.[m] as number;
          expect(kind).toBe(WATER_KIND_IDS[w.kind]);
          if (w.kind === 'none') {
            expect(Number.isNaN(tile.waterSurface?.[m] as number)).toBe(true);
          } else {
            wetCount++;
            expect(tile.waterSurface?.[m]).toBe(Math.fround(w.surfaceM));
          }
          expect(tile.heights[(vy + 1) * (TILE_MATERIAL_SAMPLES + 2) + vx + 1]).toBe(
            Math.fround(heightAt(ctx, key.ts, vx, u)),
          );
        }
      }
      expect(wetCount).toBeGreaterThan(0);
    }
    expect(tested).toBeGreaterThanOrEqual(2);
  });
  // waterAt timing is measured in Chromium (perf.browser.test.ts): Node's test runner is
  // 5 to 10 times slower for this code and not what ships.

  it('handles non-finite coordinates and invalid region bounds without hanging or poisoning cache (#645)', () => {
    const smallCtx = ctxFor('amber-reach', 'small');
    const orbitalCtx = ctxFor('amber-orbital', 'orbital');
    const water = createWater(smallCtx);

    for (const [ts0, s, u] of [
      [Number.NaN, 0, 0],
      [0, Number.NaN, 0],
      [0, 0, Number.NaN],
      [Number.POSITIVE_INFINITY, 0, 0],
      [0, Number.NEGATIVE_INFINITY, 0],
      [0, 0, Number.POSITIVE_INFINITY],
    ] as const) {
      const sample = water.waterAt(ts0, s, u);
      expect(sample.kind).toBe('none');
      expect(Number.isNaN(sample.surfaceM)).toBe(true);
      expect(sample.depthM).toBe(0);
      expect(sample.flowS).toBe(0);
      expect(sample.flowU).toBe(0);
    }

    // Coarse and fine gatherRegion reject non-finite, negative halfS, inverted u0 > u1, and overflow extents.
    const set = createCarveSet();
    for (const ctx of [smallCtx, orbitalCtx]) {
      for (const [sMid, halfS, u0, u1] of [
        [Number.NaN, 32, 0, 64],
        [0, Number.NaN, 0, 64],
        [0, 32, Number.NaN, 64],
        [0, 32, 0, Number.NaN],
        [Number.POSITIVE_INFINITY, 32, 0, 64],
        [0, Number.POSITIVE_INFINITY, 0, 64],
        [0, 32, Number.NEGATIVE_INFINITY, 64],
        [0, -1, 0, 64],
        [0, 32, 64, 0],
        [0, 1e308, -1e308, 1e308],
      ] as const) {
        gatherRegion(ctx, sMid, halfS, u0, u1, set);
        expect(set.provinces.length).toBe(0);
        expect(set.fineGrid).toBeNull();
      }
    }

    // Direct gatherFineCarves guards non-finite and inverted bounds cleanly.
    const fineOut: ProvinceCarve[] = [];
    const fineGrid = createFineCarveGrid();
    for (const [sMid, halfS, u0, u1] of [
      [Number.NaN, 32, 0, 64],
      [0, Number.POSITIVE_INFINITY, 0, 64],
      [0, -5, 0, 64],
      [0, 32, 100, 50],
      [1e308, 1e308, 0, 64],
    ] as const) {
      gatherFineCarves(orbitalCtx, sMid, halfS, u0, u1, fineOut, fineGrid);
      expect(fineOut.length).toBe(0);
      expect(fineGrid.cols).toBe(0);
      expect(fineGrid.rows).toBe(0);
      expect(fineGrid.blocks.length).toBe(0);
    }

    // carveInSet guards uninitialised sets and non-finite inputs, resetting stale WaterInfo.
    const staleInfo = emptyWaterInfo();
    staleInfo.kind = WATER_KIND_IDS.river;
    staleInfo.surfaceM = 123;
    staleInfo.flowS = 2;
    staleInfo.flowU = -1;
    expect(carveInSet(createCarveSet(), 0, 0, 42, true, staleInfo)).toBe(42);
    expect(staleInfo.kind).toBe(WATER_KIND_IDS.none);
    expect(Number.isNaN(staleInfo.surfaceM)).toBe(true);
    expect(staleInfo.flowS).toBe(0);
    expect(staleInfo.flowU).toBe(0);

    // carvePoint rejects non-finite inputs without poisoning pointSet cache for valid queries.
    resetPointCache();
    const p = provinceOf(smallCtx);
    let wetSeg = -1;
    for (let i = 0; i < p.count; i++) {
      if (((p.flags[i] as number) & (SEG_DRY | SEG_FADE_IN | SEG_FADE_OUT)) === 0) {
        wetSeg = i;
        break;
      }
    }
    expect(wetSeg).toBeGreaterThanOrEqual(0);
    const [rs, ru] = onSegment(p, wetSeg, 0.5, 0);
    const at = placeOf(smallCtx, p, rs, ru);
    const base = evalBaseHeightNormalised(smallCtx, at.ts0, at.s, at.u, 6);

    const beforeInfo = emptyWaterInfo();
    const beforeH = carvePoint(smallCtx, at.ts0, at.s, at.u, base, true, beforeInfo);

    const badInfo = emptyWaterInfo();
    badInfo.kind = WATER_KIND_IDS.lake;
    badInfo.surfaceM = 99;
    badInfo.flowS = 3;
    badInfo.flowU = 4;
    expect(carvePoint(smallCtx, Number.NaN, at.s, at.u, 55, true, badInfo)).toBe(55);
    expect(badInfo.kind).toBe(WATER_KIND_IDS.none);
    expect(Number.isNaN(badInfo.surfaceM)).toBe(true);
    expect(badInfo.flowS).toBe(0);
    expect(badInfo.flowU).toBe(0);
    expect(carvePoint(smallCtx, 1e308, 0, at.u, 77, true, badInfo)).toBe(77);
    expect(Number.isNaN(carvePoint(smallCtx, at.ts0, at.s, at.u, Number.NaN, true, badInfo))).toBe(
      true,
    );

    const afterInfo = emptyWaterInfo();
    const afterH = carvePoint(smallCtx, at.ts0, at.s, at.u, base, true, afterInfo);
    expect(afterH).toBe(beforeH);
    expect(afterInfo).toEqual(beforeInfo);
  });

  it('selects the highest wet lake surface regardless of province order on coarse rings (#843)', () => {
    const smallCtx = ctxFor('amber-reach', 'small');
    const makeLakeProvince = (provinceId: number, levelM: number): ProvinceCarve => ({
      provinceId,
      originS: 0,
      originU: 0,
      cellM: 1024,
      nx: 2,
      ny: 2,
      spanS: 2048,
      count: 0,
      ax: new Float64Array(0),
      ay: new Float64Array(0),
      bx: new Float64Array(0),
      by: new Float64Array(0),
      sa: new Float64Array(0),
      sb: new Float64Array(0),
      ha: new Float64Array(0),
      hb: new Float64Array(0),
      da: new Float64Array(0),
      db: new Float64Array(0),
      va: new Float64Array(0),
      vb: new Float64Array(0),
      valley: new Float64Array(0),
      m1: new Float64Array(0),
      m2: new Float64Array(0),
      reach: new Float64Array(0),
      flags: new Uint8Array(0),
      bucketStart: new Int32Array(5),
      bucketItems: new Int32Array(0),
      lakeIndex: new Uint16Array([0, 0, 0, 0]),
      lakeLevel: new Float64Array([levelM]),
      lakeDepth: new Float64Array([15]),
      lakeDry: new Uint8Array([0]),
      lakeNear: new Uint8Array([1, 1, 1, 1]),
      gullyDir: new Uint8Array([255, 255, 255, 255]),
    });

    const lowLake = makeLakeProvince(1, 100);
    const highLake = makeLakeProvince(2, 120);

    const setLowFirst = createCarveSet();
    setLowFirst.ctx = smallCtx;
    setLowFirst.provinces.push(lowLake, highLake);
    const infoLowFirst = emptyWaterInfo();
    carveInSet(setLowFirst, 1024, 1024, 90, false, infoLowFirst);

    const setHighFirst = createCarveSet();
    setHighFirst.ctx = smallCtx;
    setHighFirst.provinces.push(highLake, lowLake);
    const infoHighFirst = emptyWaterInfo();
    carveInSet(setHighFirst, 1024, 1024, 90, false, infoHighFirst);

    expect(infoLowFirst.kind).toBe(WATER_KIND_IDS.lake);
    expect(infoHighFirst.kind).toBe(WATER_KIND_IDS.lake);
    expect(infoLowFirst.surfaceM).toBe(120);
    expect(infoHighFirst.surfaceM).toBe(120);
  });

  it('guards nullish/degenerate contexts, gullyDepth invalid dir/NaN, bankPlateauM NaN, and stale point cache on throw', () => {
    const smallCtx = ctxFor('amber-reach', 'small');

    // createWater validates ctx eagerly.
    expect(() => createWater(null as unknown as RingContext)).toThrow(RangeError);

    // bankPlateauM guards NaN/negative/Infinity.
    expect(bankPlateauM(Number.NaN)).toBe(1);
    expect(bankPlateauM(Number.NEGATIVE_INFINITY)).toBe(1);

    // prepareProvince & provinceCarve validate nullish/malformed inputs with RangeError.
    expect(() =>
      prepareProvince(
        null as unknown as RingContext,
        null as unknown as Parameters<typeof prepareProvince>[1],
      ),
    ).toThrow(RangeError);
    expect(() => provinceCarve(null as unknown as RingContext, 0)).toThrow(RangeError);
    expect(() => provinceCarve(smallCtx, Number.NaN)).toThrow(RangeError);

    // gullyDepth returns 0 on out-of-range dir (255, -1, 8, NaN), non-finite rs/ru, and degenerate carve.
    const p = provinceOf(smallCtx);
    expect(gullyDepth(p, 0, 255, 100, 100)).toBe(0);
    expect(gullyDepth(p, 0, -1, 100, 100)).toBe(0);
    expect(gullyDepth(p, 0, 8, 100, 100)).toBe(0);
    expect(gullyDepth(p, 0, Number.NaN, 100, 100)).toBe(0);
    expect(gullyDepth(p, 0, 0, Number.NaN, 100)).toBe(0);
    expect(gullyDepth(p, 0, 0, 100, Number.POSITIVE_INFINITY)).toBe(0);
    expect(gullyDepth(null as unknown as ProvinceCarve, 0, 0, 100, 100)).toBe(0);

    // gatherRegion, carveInSet, and carvePoint guard nullish ctx/set and degenerate circumferenceM.
    const set = createCarveSet();
    expect(() => gatherRegion(null as unknown as RingContext, 0, 32, 0, 64, set)).not.toThrow();
    expect(set.provinces.length).toBe(0);
    expect(() => gatherRegion(smallCtx, 0, 32, 0, 64, null as unknown as typeof set)).not.toThrow();
    const zeroRingCtx = {
      ...smallCtx,
      spec: { ...smallCtx.spec, circumferenceM: 0 },
    } as RingContext;
    gatherRegion(zeroRingCtx, 0, 32, 0, 64, set);
    expect(set.provinces.length).toBe(0);

    const info = emptyWaterInfo();
    expect(carveInSet(null as unknown as typeof set, 0, 0, 42, true, info)).toBe(42);
    expect(info.kind).toBe(WATER_KIND_IDS.none);
    expect(carvePoint(null as unknown as RingContext, 0, 0, 0, 42, true, info)).toBe(42);
    expect(info.kind).toBe(WATER_KIND_IDS.none);

    // A throw inside gatherRegion must not leave the prior pointSet cache key aliasing a wiped set.
    resetPointCache();
    let wetSeg = -1;
    for (let i = 0; i < p.count; i++) {
      if (((p.flags[i] as number) & (SEG_DRY | SEG_FADE_IN | SEG_FADE_OUT)) === 0) {
        wetSeg = i;
        break;
      }
    }
    expect(wetSeg).toBeGreaterThanOrEqual(0);
    const [rs, ru] = onSegment(p, wetSeg, 0.5, 0);
    const at = placeOf(smallCtx, p, rs, ru);
    const base = evalBaseHeightNormalised(smallCtx, at.ts0, at.s, at.u, 6);
    const beforeH = carvePoint(smallCtx, at.ts0, at.s, at.u, base, true, emptyWaterInfo());
    const throwingCtx = {
      get spec() {
        throw new Error('transient spec error');
      },
    } as unknown as RingContext;
    expect(() => carvePoint(throwingCtx, 0, 0, 0, 10, true, emptyWaterInfo())).toThrow(
      'transient spec error',
    );
    const afterH = carvePoint(smallCtx, at.ts0, at.s, at.u, base, true, emptyWaterInfo());
    expect(afterH).toBe(beforeH);
  });

  it('scales dampA by (1 - fade) on SEG_FADE_IN lake outflows (issue #6315, WASM/TS 0-ULP)', () => {
    const v2SmallCtx = ringContext({
      ...ringSpecFromName('ranlel-vospe-donpos', presets.small).spec,
      terrainVersion: 2,
    });
    for (const [tu, maxAllowedJump] of [
      [78, 40],
      [77, 35],
    ] as const) {
      const key = { level: 4 as const, ts: 203, tu };
      const tileWasm = generateTile(v2SmallCtx, key);
      const tileTs = generateTileTs(v2SmallCtx, key);

      expect(tileWasm.heights).toEqual(tileTs.heights);
      expect(tileWasm.material).toEqual(tileTs.material);

      let maxJump = 0;
      let maxOutflow = 0;
      for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
        const row = (vy + 1) * TILE_HEIGHT_SAMPLES;
        const nextRow = (vy + 2) * TILE_HEIGHT_SAMPLES;
        for (let vx = 0; vx < TILE_MATERIAL_SAMPLES; vx++) {
          const col = vx + 1;
          const h = tileWasm.heights[row + col] as number;
          const jx =
            vx + 1 < TILE_MATERIAL_SAMPLES
              ? Math.abs(h - (tileWasm.heights[row + col + 1] as number))
              : 0;
          const jy =
            vy + 1 < TILE_MATERIAL_SAMPLES
              ? Math.abs(h - (tileWasm.heights[nextRow + col] as number))
              : 0;
          const j = Math.max(jx, jy);
          if (j > maxJump) maxJump = j;
          if (tu === 78 && vx >= 43 && vx <= 51 && vy <= 8 && j > maxOutflow) maxOutflow = j;
        }
      }
      expect(maxJump).toBeLessThan(maxAllowedJump);
      if (tu === 78) expect(maxOutflow).toBeLessThan(25);
    }
  });
});

void TERRAIN_OCTAVES;
