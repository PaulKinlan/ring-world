import { floorMod, type OverviewData } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { jobHandler } from '../water/job.ts';
import { generateWaterNetwork } from '../water/network/network.ts';
import { packNetwork, unpackNetwork } from '../water/network/pack.ts';
import { CELL_IN, CELL_LAKE, CELL_RIVER, type WaterNetwork } from '../water/network/tree.ts';
import {
  addNetworkToOverview,
  addPackedNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  createOverviewInlandWaterForSpec,
  overviewProvinceAt,
  overviewProvinceCount,
  overviewProvinceOrder,
  overviewStartColumn,
} from './inland-water.ts';
import { generateOverview, overviewSize } from './overview.ts';
import { overviewWaterJob, packOverviewWater } from './overview-water-job.ts';
import { setInlandWaterWasmFallbackForTest } from './preview/wasm/index.ts';

const ctx = ringContext(ringSpecFromName('amber-reach', presets.small).spec);
const W = 64;
const H = 8;
const texelS = ctx.spec.circumferenceM / W;
const texelU = ctx.spec.widthM / H;

/** A network of 1 km cells inside texel (0, 0): a lake over the first `lakeCells`, a river beside it. */
function net(
  lakeCells: number,
  riverWidthM: number,
  originS = 0,
  level = -50,
  id = 7,
): WaterNetwork {
  const cellM = 1024;
  const nx = Math.floor(texelS / cellM);
  const ny = Math.floor(texelU / cellM);
  const n = nx * ny;
  const flags = new Uint8Array(n);
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  const widthM = new Float32Array(n);
  const levelM = new Float32Array(n).fill(level);
  for (let c = 0; c < n; c++) {
    if (c < lakeCells) {
      flags[c] = CELL_IN | CELL_LAKE;
      lakeIndex[c] = 0;
    } else {
      flags[c] = CELL_IN | CELL_RIVER;
      widthM[c] = riverWidthM;
    }
  }
  return {
    provinceId: id,
    originS,
    originU: -ctx.spec.widthM / 2,
    cellM,
    nx,
    ny,
    flags,
    lakeIndex,
    widthM,
    levelM,
    lakes: [
      {
        levelM: -50,
        areaM2: 0,
        maxDepthM: 1,
        outletCell: -1,
        cellCount: lakeCells,
        flags: 0,
        polygon: new Float32Array(),
      },
    ],
  } as unknown as WaterNetwork;
}

function land(): OverviewData {
  return {
    ringKey: ctx.ringKey,
    width: W,
    height: H,
    rows: [0, H],
    albedo: new Uint8Array(W * H * 4),
    heights: new Float32Array(W * H).fill(100),
  };
}

describe('inland water on the overview', () => {
  it('replays compact replies exactly across overlapping provinces, seam and duplicate jobs', () => {
    const ref = createOverviewInlandWater(ctx, W, H);
    const actual = createOverviewInlandWater(ctx, W, H);
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    for (const n of [net(3, 17.31, -250), net(cells, 61.71, -250, -100, 8), net(0, 0, 0, 0, 9)]) {
      const data = packOverviewWater(ctx, n, W, H);
      expect(addPackedNetworkToOverview(ctx.spec, actual, data)).toEqual(
        addNetworkToOverview(ctx, ref, n),
      );
      expect(addPackedNetworkToOverview(ctx.spec, actual, data)).toBeNull();
    }
    const a = land();
    const b = land();
    expect(applyInlandWater(ref, a)).toBe(true);
    expect(applyInlandWater(actual, b)).toBe(true);
    expect(actual).toEqual(ref);
    expect(b).toEqual(a);
  });

  it('transfers only overview overlaps for real generation jobs', async () => {
    const [width, height] = overviewSize(ctx.spec);
    const ref = createOverviewInlandWater(ctx, width, height);
    const actual = createOverviewInlandWater(ctx, width, height);
    let bytes = 0;
    let full = 0;
    for (const id of overviewProvinceOrder(ctx, 0).slice(0, 12)) {
      const n = generateWaterNetwork(ctx, id);
      full += packNetwork(n).byteLength;
      const { result, transfer } = await jobHandler.handle(ctx, overviewWaterJob(ctx.ringKey, id));
      expect(transfer?.[0]).toBe(result.data);
      bytes += result.data.byteLength;
      expect(addPackedNetworkToOverview(ctx.spec, actual, result.data)).toEqual(
        addNetworkToOverview(ctx, ref, n),
      );
    }
    expect(bytes).toBeLessThan(full / 10);
    expect(actual.coverM2.some((x) => x > 0)).toBe(true);
    expect(actual.coverM2.buffer).toEqual(ref.coverM2.buffer);
    expect(actual.levelM.buffer).toEqual(ref.levelM.buffer);
  });
  it('turns a texel to water once lakes and channels cover half of it', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    expect(addNetworkToOverview(ctx, w, net(Math.floor(cells * 0.3), 10))).toEqual([0, 1]);
    const a = land();
    expect(applyInlandWater(w, a)).toBe(false);

    const w2 = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, w2, net(Math.ceil(cells * 0.75), 10));
    const b = land();
    expect(applyInlandWater(w2, b)).toBe(true);
    expect(b.albedo[3]).toBe(255);
    expect(b.heights[0]).toBe(-50);
    expect(b.albedo[7]).toBe(0); // the next texel along is untouched
    // The same province twice adds nothing.
    expect(addNetworkToOverview(ctx, w2, net(cells, 10))).toBeNull();
  });

  it('counts a cell by its overlap with each texel, not by its centre', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    // 80% of a texel's worth of lake, straddling the border between texels 0 and 1 (s wraps).
    addNetworkToOverview(ctx, w, net(Math.ceil(cells * 0.8), 0, -texelS / 2));
    const a = land();
    // Each side holds about 40%: neither turns to water.
    expect(applyInlandWater(w, a)).toBe(false);
    const total = Array.from(w.coverM2).reduce((x, y) => x + y, 0);
    expect(total).toBeCloseTo(Math.ceil(cells * 0.8) * 1024 * 1024, -3);
  });

  it('lets a later, lower lake lower a texel already stamped', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, w, net(cells, 0, 0, 80, 1));
    const a = land();
    expect(applyInlandWater(w, a)).toBe(true);
    expect(a.heights[0]).toBe(80);
    addNetworkToOverview(ctx, w, net(1, 0, 0, 20, 2));
    expect(applyInlandWater(w, a)).toBe(true);
    expect(a.heights[0]).toBe(20);
    expect(applyInlandWater(w, a)).toBe(false);
  });

  it('lists every province once, nearest first', () => {
    const order = overviewProvinceOrder(ctx, ctx.spec.circumferenceM * 0.5);
    expect(new Set(order).size).toBe(order.length);
    expect(order.length).toBe(ctx.provincePeriodS * 6);
    expect(Math.floor((order[0] as number) / 8)).toBe(Math.floor(ctx.provincePeriodS / 2));
  });

  it('matches overviewProvinceOrder exactly via O(1) overviewProvinceAt across even and odd periods', () => {
    for (const preset of [presets.bishop, presets.tuned, presets.small]) {
      const spec = ringSpecFromName('amber-hollow', preset).spec;
      const rCtx = ringContext(spec);
      for (const frac of [-0.17, 0, 0.37, 0.5, 0.99]) {
        const sM = spec.circumferenceM * frac;
        const expected = overviewProvinceOrder(rCtx, sM);
        const total = overviewProvinceCount(spec);
        const startCol = overviewStartColumn(spec, sM);
        expect(total).toBe(expected.length);
        let mismatches = 0;
        for (let i = 0; i < total; i++) {
          if (overviewProvinceAt(spec, startCol, i) !== expected[i]) mismatches++;
        }
        expect(mismatches).toBe(0);
      }
    }
    // Exercise an odd province column period explicitly (Math.round(9/4 * 4) = 9).
    const oddSpec = { circumferenceM: 90_000, widthM: 40_000 };
    const total = overviewProvinceCount(oddSpec);
    expect(total).toBe(9 * 6);
    const startCol = overviewStartColumn(oddSpec, 20_000);
    const cols: number[] = [];
    for (let i = 0; i < total; i += 6)
      cols.push(Math.floor(overviewProvinceAt(oddSpec, startCol, i) / 8));
    expect(cols).toEqual([2, 3, 1, 4, 0, 5, 8, 6, 7]);
  });

  it('matches unpackNetwork + addNetworkToOverview bit-for-bit across all 300 packed bishop provinces', () => {
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const bCtx = ringContext(bishop);
    const [bw, bh] = overviewSize(bishop);
    const fromCtx = createOverviewInlandWater(bCtx, bw, bh);
    const fromSpec = createOverviewInlandWaterForSpec(bishop, bw, bh);
    expect(fromSpec.ringKey).toBe(fromCtx.ringKey);
    expect(fromSpec.rgb).toEqual(fromCtx.rgb);
    expect(fromSpec.texelS).toBe(fromCtx.texelS);
    expect(fromSpec.texelU).toBe(fromCtx.texelU);

    const order = overviewProvinceOrder(bCtx, 0);
    const packed = order.map((id) => packNetwork(generateWaterNetwork(bCtx, id)));
    for (const buf of packed) {
      const rA = addNetworkToOverview(bCtx, fromCtx, unpackNetwork(buf));
      const rB = addPackedNetworkToOverview(bishop, fromSpec, buf);
      expect(rB).toEqual(rA);
    }
    expect(fromSpec.added.size).toBe(fromCtx.added.size);
    expect(fromSpec.coverM2).toEqual(fromCtx.coverM2);
    expect(fromSpec.levelM).toEqual(fromCtx.levelM);
    // Duplicate province returns null without double-counting.
    expect(addPackedNetworkToOverview(bishop, fromSpec, packed[0] as ArrayBuffer)).toBeNull();
    // Header & length validation matches unpackNetwork.
    expect(() => addPackedNetworkToOverview(bishop, fromSpec, new ArrayBuffer(16))).toThrow(
      RangeError,
    );
    const badVer = (packed[0] as ArrayBuffer).slice(0);
    new Uint8Array(badVer)[0] = 99;
    expect(() => addPackedNetworkToOverview(bishop, fromSpec, badVer)).toThrow(RangeError);
    expect(() =>
      addPackedNetworkToOverview(bishop, fromSpec, (packed[0] as ArrayBuffer).slice(0, 64)),
    ).toThrow(RangeError);
  });

  it('restricts applyInlandWater scanning to the requested dirtyRows range', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWaterForSpec(ctx.spec, W, H);
    addNetworkToOverview(ctx, w, net(Math.ceil(cells * 0.75), 0));
    const b = land();
    expect(applyInlandWater(w, b, [2, 6])).toBe(false);
    expect(b.albedo[3]).toBe(0);
    expect(applyInlandWater(w, b, [0, 1])).toBe(true);
    expect(b.albedo[3]).toBe(255);
  });

  it('guards ringKey mismatch, invalid dimensions, out-of-range indices, and malformed network cells', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, w, net(Math.ceil(cells * 0.75), 0, 0, -40, 11));

    // Different ringKey with identical width/height must be rejected without poisoning w.stamped.
    const otherCtx = ringContext(ringSpecFromName('other-ring', presets.small).spec);
    const foreignBand: OverviewData = { ...land(), ringKey: otherCtx.ringKey };
    expect(applyInlandWater(w, foreignBand)).toBe(false);
    expect(foreignBand.albedo[3]).toBe(0);
    expect(w.stamped[0]).toBe(0);

    // Invalid band rows, undersized buffers, and non-finite dirtyRows are rejected safely.
    expect(applyInlandWater(w, { ...land(), rows: [-1, H] })).toBe(false);
    expect(applyInlandWater(w, { ...land(), rows: [0, H + 1] })).toBe(false);
    expect(applyInlandWater(w, { ...land(), albedo: new Uint8Array(4) })).toBe(false);
    expect(applyInlandWater(w, land(), [Number.NaN, H])).toBe(false);
    expect(applyInlandWater(w, land(), [0, Number.POSITIVE_INFINITY])).toBe(false);

    // Applying to the matching ring's band afterwards still stamps cleanly.
    const realBand = land();
    expect(applyInlandWater(w, realBand)).toBe(true);
    expect(realBand.albedo[3]).toBe(255);
    expect(realBand.heights[0]).toBe(-40);

    // Dimension validation matches generateOverview.
    const unsafeInt = Number.MAX_SAFE_INTEGER + 1;
    expect(() => createOverviewInlandWater(ctx, 0, H)).toThrow(RangeError);
    expect(() => createOverviewInlandWater(ctx, W, 0)).toThrow(RangeError);
    expect(() => createOverviewInlandWater(ctx, -2, -2)).toThrow(RangeError);
    expect(() => createOverviewInlandWater(ctx, 1.5, H)).toThrow(RangeError);
    expect(() => createOverviewInlandWaterForSpec(ctx.spec, Number.NaN, H)).toThrow(RangeError);
    expect(() => createOverviewInlandWaterForSpec(ctx.spec, unsafeInt, H)).toThrow(RangeError);
    expect(() => createOverviewInlandWaterForSpec(ctx.spec, 1e9, 1e9)).toThrow(RangeError);

    // Province ordering & indexing guards.
    expect(() => overviewStartColumn(ctx.spec, Number.NaN)).toThrow(RangeError);
    expect(() => overviewStartColumn(ctx.spec, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => overviewProvinceOrder(ctx, Number.NaN)).toThrow(RangeError);
    expect(() => overviewProvinceOrder(ctx, Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    const total = overviewProvinceCount(ctx.spec);
    expect(() => overviewProvinceAt(ctx.spec, Number.NaN, 0)).toThrow(RangeError);
    expect(() => overviewProvinceAt(ctx.spec, 0.5, 0)).toThrow(RangeError);
    expect(() => overviewProvinceAt(ctx.spec, 0, -1)).toThrow(RangeError);
    expect(() => overviewProvinceAt(ctx.spec, 0, total)).toThrow(RangeError);
    expect(() => overviewProvinceAt(ctx.spec, 0, 1.5)).toThrow(RangeError);

    // Malformed network geometry throws without mutating w.added.
    const badNet = { ...net(1, 10, 0, -50, 99), cellM: 0 };
    expect(() => addNetworkToOverview(ctx, w, badNet)).toThrow(RangeError);
    expect(w.added.has(99)).toBe(false);
    expect(() =>
      addNetworkToOverview(ctx, w, { ...net(1, 10, Number.POSITIVE_INFINITY, -50, 100) }),
    ).toThrow(RangeError);
    expect(w.added.has(100)).toBe(false);

    // Negative / NaN river widths and non-finite levels do not poison coverM2 or levelM.
    const wClean = createOverviewInlandWater(ctx, W, H);
    const baseline = net(Math.ceil(cells * 0.6), 0, 0, -30, 21);
    addNetworkToOverview(ctx, wClean, baseline);
    const coverBefore = wClean.coverM2[0] as number;
    const poison = net(0, -500, 0, Number.NEGATIVE_INFINITY, 22);
    poison.widthM[0] = Number.NaN;
    addNetworkToOverview(ctx, wClean, poison);
    expect(wClean.coverM2[0]).toBe(coverBefore);
    expect(wClean.levelM[0]).toBe(-30);

    // Packed network geometry & river-width guards match addNetworkToOverview.
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const bCtx = ringContext(bishop);
    const wPacked = createOverviewInlandWaterForSpec(bishop, 64, 8);
    const sampleBuf = packNetwork(
      generateWaterNetwork(bCtx, overviewProvinceOrder(bCtx, 0)[0] as number),
    );
    const badCellBuf = sampleBuf.slice(0);
    new DataView(badCellBuf).setFloat32(24, 0, true);
    expect(() => addPackedNetworkToOverview(bishop, wPacked, badCellBuf)).toThrow(RangeError);
    expect(() =>
      addPackedNetworkToOverview(bishop, wPacked, null as unknown as ArrayBuffer),
    ).toThrow(RangeError);
    // Odd polyFloats count is rejected before mutating wPacked.added (#861).
    const oddPolyBuf = new ArrayBuffer(64 + 4);
    const oddView = new DataView(oddPolyBuf);
    oddView.setUint8(0, 1);
    oddView.setFloat32(24, 1000, true);
    oddView.setUint32(48, 1, true);
    expect(() => addPackedNetworkToOverview(bishop, wPacked, oddPolyBuf)).toThrow(RangeError);
    expect(wPacked.added.size).toBe(0);

    // Cell hugging +half within 1 ULP never indexes ya === w.height.
    const wEdge = createOverviewInlandWater(ctx, W, H);
    const edgeNet = net(cells, 0, 0, -25, 33);
    const half = ctx.spec.widthM * 0.5;
    (edgeNet as { originU: number }).originU = half - 1e-13;
    expect(() => addNetworkToOverview(ctx, wEdge, edgeNet)).not.toThrow();
    expect(wEdge.coverM2.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
  });

  it('rejects oversized cellM, invalid ring dimensions, and undersized network arrays before mutating w.added (#1013)', () => {
    const w = createOverviewInlandWater(ctx, W, H);

    // Non-positive or non-finite ring dimensions in createOverviewInlandWaterForSpec / addPackedNetworkToOverview.
    expect(() =>
      createOverviewInlandWaterForSpec({ ...ctx.spec, circumferenceM: 0 }, W, H),
    ).toThrow(RangeError);
    expect(() =>
      createOverviewInlandWaterForSpec({ ...ctx.spec, circumferenceM: Number.NaN }, W, H),
    ).toThrow(RangeError);
    expect(() => createOverviewInlandWaterForSpec({ ...ctx.spec, widthM: -10 }, W, H)).toThrow(
      RangeError,
    );
    expect(() => overviewStartColumn({ ...ctx.spec, circumferenceM: Number.NaN }, 0)).toThrow(
      RangeError,
    );

    // Oversized cellM (> circumferenceM or overflowing cellA) must throw RangeError without hanging or mutating w.added.
    const hugeUnpacked = { ...net(1, 0, 0, -50, 701), cellM: ctx.spec.circumferenceM * 2 };
    expect(() => addNetworkToOverview(ctx, w, hugeUnpacked)).toThrow(RangeError);
    expect(w.added.has(701)).toBe(false);
    const overflowCellA = { ...net(1, 0, 0, -50, 704), cellM: 1e200 };
    expect(() => addNetworkToOverview(ctx, w, overflowCellA)).toThrow(RangeError);
    expect(w.added.has(704)).toBe(false);

    // Undersized typed arrays / invalid nx, ny must throw RangeError without mutating w.added.
    const shortFlags = { ...net(1, 0, 0, -50, 702), flags: new Uint8Array(0) };
    expect(() => addNetworkToOverview(ctx, w, shortFlags)).toThrow(RangeError);
    expect(w.added.has(702)).toBe(false);
    const badDims = { ...net(1, 0, 0, -50, 703), nx: -1 };
    expect(() => addNetworkToOverview(ctx, w, badDims)).toThrow(RangeError);
    expect(w.added.has(703)).toBe(false);

    // Packed buffer with oversized Float32 cellM (including 1e30 which previously hung accumulateCellOverlap)
    // or bad spec.widthM must throw RangeError before mutating w.added.
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const bCtx = ringContext(bishop);
    const wPacked = createOverviewInlandWaterForSpec(bishop, 64, 8);
    const sampleBuf = packNetwork(
      generateWaterNetwork(bCtx, overviewProvinceOrder(bCtx, 0)[0] as number),
    );
    const oversizedPacked = sampleBuf.slice(0);
    new DataView(oversizedPacked).setFloat32(24, bishop.circumferenceM * 2, true);
    expect(() => addPackedNetworkToOverview(bishop, wPacked, oversizedPacked)).toThrow(RangeError);
    expect(wPacked.added.size).toBe(0);
    const extremePacked = sampleBuf.slice(0);
    new DataView(extremePacked).setFloat32(24, 1e30, true);
    expect(() => addPackedNetworkToOverview(bishop, wPacked, extremePacked)).toThrow(RangeError);
    expect(wPacked.added.size).toBe(0);
    expect(() => addPackedNetworkToOverview({ widthM: 0 }, wPacked, sampleBuf)).toThrow(RangeError);
    expect(wPacked.added.size).toBe(0);
  });

  it('accumulates great-ring cells ending on exact texel boundaries without Float64 ULP spill (#1195)', () => {
    const greatSpec = ringSpecFromName('great-ulp', presets.great).spec;
    const gCtx = ringContext(greatSpec);
    const gw = 16384;
    const gh = 16;
    const gWater = createOverviewInlandWater(gCtx, gw, gh);
    const cellM = 8_388_608;
    const targetCol = 10_000;
    // End strictly on the upper edge of texel `targetCol` (~5.85e11 m, where sb - 1e-9 === sb in f64).
    const sb = (targetCol + 1) * gWater.texelS;
    expect(sb - 1e-9).toBe(sb);
    const originS = sb - cellM;
    const singleCell: WaterNetwork = {
      provinceId: 909,
      originS,
      originU: -gCtx.halfWidthM,
      cellM,
      nx: 1,
      ny: 1,
      flags: new Uint8Array([CELL_IN | CELL_LAKE]),
      lakeIndex: new Uint16Array([0]),
      widthM: new Float32Array([0]),
      levelM: new Float32Array([-15]),
      lakes: [
        {
          levelM: -15,
          areaM2: cellM * cellM,
          maxDepthM: 5,
          outletCell: -1,
          cellCount: 1,
          flags: 0,
          polygon: new Float32Array(),
        },
      ],
    } as unknown as WaterNetwork;

    const rows = addNetworkToOverview(gCtx, gWater, singleCell);
    expect(rows).toEqual([0, 1]);
    expect(gWater.coverM2[targetCol]).toBeCloseTo(cellM * cellM, -4);
    expect(gWater.levelM[targetCol]).toBe(-15);
    expect(gWater.coverM2[targetCol + 1]).toBe(0);
  });

  it('guards NaN need, undersized inland-water buffers, extreme sM, and nullish inputs', () => {
    const { spec } = ringSpecFromName('iw-guards-small', presets.small);
    const ctx = ringContext(spec);
    const band = generateOverview(ctx, 64, 16);
    const w = createOverviewInlandWater(ctx, 64, 16);

    // 1. applyInlandWater with NaN or <= 0 texelS/texelU must NOT stamp dry texels as water.
    const albedoBefore = new Uint8Array(band.albedo);
    expect(applyInlandWater({ ...w, texelS: Number.NaN }, band)).toBe(false);
    expect(applyInlandWater({ ...w, texelU: 0 }, band)).toBe(false);
    expect(applyInlandWater(null as unknown as typeof w, band)).toBe(false);
    expect(applyInlandWater(w, null as unknown as typeof band)).toBe(false);
    expect(applyInlandWater({ ...w, coverM2: new Float32Array(1) }, band)).toBe(false);
    expect(band.albedo).toEqual(albedoBefore);

    // 2. overviewProvinceAt validates spec dims; overviewStartColumn handles extreme sM without NaN.
    expect(() => overviewProvinceAt({ circumferenceM: 0, widthM: 1000 }, 0, 0)).toThrow(RangeError);
    expect(() => overviewProvinceAt(null as unknown as typeof spec, 0, 0)).toThrow(RangeError);
    expect(() => overviewProvinceCount(null as unknown as typeof spec)).toThrow(RangeError);
    expect(() => overviewProvinceOrder(null as unknown as typeof ctx, 0)).toThrow(RangeError);
    const colExtreme = overviewStartColumn({ circumferenceM: 0.5, widthM: 1000 }, 1e308);
    expect(Number.isInteger(colExtreme)).toBe(true);
    expect(colExtreme).toBeGreaterThanOrEqual(0);
    expect(colExtreme).toBeLessThan(8);

    // 3. Undersized inland-water buffers reject before mutating w.added.
    const badW = { ...w, coverM2: new Float32Array(1), added: new Set<number>() };
    expect(() => addPackedNetworkToOverview(spec, badW, new ArrayBuffer(64))).toThrow(RangeError);
    expect(badW.added.size).toBe(0);
    expect(() =>
      addNetworkToOverview(null as unknown as typeof ctx, w, null as unknown as WaterNetwork),
    ).toThrow(RangeError);
  });

  it('preserves exact floorMod(sM / C, 1) * P column indexing and TS/WASM +-Infinity parity', () => {
    // 1. C = 3.7e7, P = 1234: unwrapped sM must match Math.floor(floorMod(sM / C, 1) * P) exactly.
    const circM = 3.7e7;
    const periodS = 1234;
    const widthM = (circM / periodS) * 4;
    const wideSpec = { circumferenceM: circM, widthM };
    expect(overviewProvinceCount(wideSpec)).toBe(periodS * 6);
    for (let k = 0; k < periodS; k += 17) {
      for (const wrap of [-2, -1, 0, 1, 5]) {
        const sM = wrap * circM + (k / periodS) * circM;
        const expected = Math.min(
          periodS - 1,
          Math.max(0, Math.floor(floorMod(sM / circM, 1) * periodS)),
        );
        expect(overviewStartColumn(wideSpec, sM)).toBe(expected);
      }
    }

    // 2. applyInlandWater TS fallback matches WASM f64.ge / f32.lt semantics on +-Infinity & NaN.
    const wTs = createOverviewInlandWater(ctx, W, H);
    const wWasm = createOverviewInlandWater(ctx, W, H);
    for (const w of [wTs, wWasm]) {
      // texel 0: +Infinity cover, -Infinity level (must stamp AND lower to -Infinity)
      w.coverM2[0] = Number.POSITIVE_INFINITY;
      w.levelM[0] = Number.NEGATIVE_INFINITY;
      // texel 1: +Infinity cover, NaN level (must stamp, heights untouched)
      w.coverM2[1] = Number.POSITIVE_INFINITY;
      w.levelM[1] = Number.NaN;
      // texel 2: NaN cover, -25 level (must NOT stamp)
      w.coverM2[2] = Number.NaN;
      w.levelM[2] = -25;
    }

    const bandTs = land();
    const bandWasm = land();
    try {
      setInlandWaterWasmFallbackForTest(true);
      const changedTs = applyInlandWater(wTs, bandTs);
      setInlandWaterWasmFallbackForTest(false);
      const changedWasm = applyInlandWater(wWasm, bandWasm);

      expect(changedTs).toBe(true);
      expect(changedTs).toBe(changedWasm);
      expect(bandTs.albedo).toEqual(bandWasm.albedo);
      expect(bandTs.heights).toEqual(bandWasm.heights);
      expect(wTs.stamped).toEqual(wWasm.stamped);
      expect(bandTs.albedo[3]).toBe(255);
      expect(bandTs.heights[0]).toBe(Number.NEGATIVE_INFINITY);
      expect(bandTs.albedo[7]).toBe(255);
      expect(bandTs.heights[1]).toBe(100);
      expect(bandTs.albedo[11]).toBe(0);
    } finally {
      setInlandWaterWasmFallbackForTest(false);
    }
  });
});
