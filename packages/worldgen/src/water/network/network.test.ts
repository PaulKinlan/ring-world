// Invariants of the river and lake network (task worldgen-water-network, step 1).
import { BUDGETS, type GenJob } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { discoverJobHandlers } from '../../worker.ts';
import { prepareProvince, SEG_DRY } from '../carve/prepare.ts';
import { jobHandler } from '../job.ts';
import { crossingBetween, provinceCrossings } from './crossings.ts';
import { FEATURE_KIND, findFeatures } from './features.ts';
import { evaporationM, finishLakes, LAKE_CLOSED, LAKE_SALTY, terminalLakesTs } from './lakes.ts';
import { clearWaterNetworkCache, generateWaterNetwork, packedWaterNetwork } from './network.ts';
import {
  PACKED_LAKE_BYTES,
  PACKED_NETWORK_HEADER_BYTES,
  packedNetworkLayout,
  packNetwork,
  unpackNetwork,
  WATER_NETWORK_VERSION,
} from './pack.ts';
import {
  DRY_RAIN_MM,
  outflowPerennialDischarge,
  provinceCellOf,
  provinceIdAt,
  provinceIdOf,
  provinceNode,
} from './province.ts';
import {
  buildTree,
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_OUTLET,
  CELL_RIVER,
  CELL_STREAM,
  DOWN_NONE,
  DOWN_OUTFLOW,
  downIndex,
  type WaterNetwork,
} from './tree.ts';

const CLASSES = Object.keys(presets).sort();

function ctxFor(name: string, preset: string) {
  return ringContext(ringSpecFromName(name, presets[preset]).spec);
}

/** A spread of province ids over a ring: 6 along it, 3 across. */
function sampleIds(ctx: ReturnType<typeof ringContext>): number[] {
  const ids = new Set<number>();
  for (let k = 0; k < 6; k++) {
    for (const uf of [-0.8, 0.05, 0.6]) {
      ids.add(
        provinceIdAt(ctx, Math.floor((ctx.tilesAround0 * (k + 0.3)) / 6), 7, ctx.halfWidthM * uf),
      );
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function checkTree(net: WaterNetwork): void {
  const n = net.nx * net.ny;
  // 0 = unvisited, 1 = visiting on current trace, 2 = verified path to a valid outlet.
  const state = new Uint8Array(n);
  const trace: number[] = [];
  for (let c = 0; c < n; c++) {
    const f = net.flags[c] as number;
    if ((f & CELL_IN) === 0) {
      if (net.down[c] !== DOWN_NONE) {
        throw new Error(
          `outside cell ${c} of province ${net.provinceId} has down=${String(net.down[c])}`,
        );
      }
      continue;
    }
    if (state[c] === 2) continue;
    // Exactly one downstream neighbour, inside the province, until a verified outlet.
    trace.length = 0;
    let at = c;
    while (state[at] !== 2 && ((net.flags[at] as number) & CELL_OUTLET) === 0) {
      if (state[at] === 1) throw new Error(`cycle in province ${net.provinceId} at cell ${at}`);
      state[at] = 1;
      trace.push(at);
      const d = downIndex(net, at);
      if (d < 0 || d >= n) {
        throw new Error(`cell ${at} of province ${net.provinceId} has no downstream cell`);
      }
      if (((net.flags[d] as number) & CELL_IN) !== CELL_IN) {
        throw new Error(`cell ${at} of province ${net.provinceId} drains outside province to ${d}`);
      }
      // The level never rises downstream (negated <= also rejects NaN).
      const levelAt = net.levelM[at] as number;
      const levelD = net.levelM[d] as number;
      if (!(levelD <= levelAt)) {
        throw new Error(
          `level rises downstream in province ${net.provinceId}: cell ${at} (${levelAt}) -> ${d} (${levelD})`,
        );
      }
      at = d;
    }
    if (state[at] === 0) {
      const downAt = net.down[at];
      if (downAt !== DOWN_NONE && downAt !== DOWN_OUTFLOW) {
        throw new Error(
          `outlet cell ${at} of province ${net.provinceId} has down=${String(downAt)}`,
        );
      }
      state[at] = 2;
    }
    for (let i = 0; i < trace.length; i++) {
      state[trace[i] as number] = 2;
    }
  }
  for (const x of net.crossings) {
    if (x.cell < 0) continue;
    if (x.dir === 1) {
      expect(net.down[x.cell]).toBe(DOWN_OUTFLOW);
      expect(net.levelM[x.cell]).toBe(Math.fround(x.heightM));
      // The border channel carries what the crossing promises downstream.
      expect(net.dischargeM3s[x.cell]).toBe(Math.fround(x.dischargeM3s));
      expect((net.flags[x.cell] as number) & (CELL_RIVER | CELL_STREAM)).not.toBe(0);
    } else {
      expect(net.levelM[x.cell] as number).toBeLessThanOrEqual(Math.fround(x.heightM));
    }
  }
  // Every lake is one edge-connected patch, so its outline covers all its cells.
  net.lakes.forEach((lake, li) => {
    const cells: number[] = [];
    for (let c = 0; c < n; c++) if (net.lakeIndex[c] === li) cells.push(c);
    expect(cells.length).toBe(lake.cellCount);
    const set = new Set(cells);
    const seen = new Set([cells[0]]);
    const queue = [cells[0] as number];
    for (let q = 0; q < queue.length; q++) {
      const c = queue[q] as number;
      const i = c % net.nx;
      for (const k of [i > 0 ? c - 1 : -1, i < net.nx - 1 ? c + 1 : -1, c - net.nx, c + net.nx]) {
        if (set.has(k) && !seen.has(k)) {
          seen.add(k);
          queue.push(k);
        }
      }
    }
    expect(seen.size).toBe(cells.length);
  });
}

describe('province ids', () => {
  it('round-trip and match the terrain province blend', () => {
    const ctx = ctxFor('id-check', 'small');
    for (const id of sampleIds(ctx)) {
      const { cellS, cellU } = provinceCellOf(ctx, id);
      expect(provinceIdOf(cellS, cellU)).toBe(id);
    }
    expect(() => provinceCellOf(ctx, -1)).toThrow();
    expect(() => provinceCellOf(ctx, ctx.provincePeriodS * 8)).toThrow();
  });
});

describe('drainage tree', () => {
  for (const preset of CLASSES) {
    it(`every cell reaches an outlet and levels never rise downstream (${preset})`, () => {
      const ctx = ctxFor(`tree-${preset}`, preset);
      for (const id of sampleIds(ctx).slice(0, 8)) checkTree(generateWaterNetwork(ctx, id));
    }, 60_000);
  }
});

describe('crossings', () => {
  it('both sides of a border agree bit for bit, and heights fall along the province graph', () => {
    for (const preset of CLASSES) {
      const ctx = ctxFor(`cross-${preset}`, preset);
      for (const id of sampleIds(ctx)) {
        const node = provinceNode(ctx, id);
        const { inflows, outflow } = provinceCrossings(ctx, id);
        for (const nb of node.neighbours) {
          expect(crossingBetween(ctx, id, nb)).toEqual(crossingBetween(ctx, nb, id));
        }
        for (const x of [...inflows, ...(outflow ? [outflow] : [])]) {
          expect(Math.abs(x.uM)).toBeLessThanOrEqual(ctx.halfWidthM);
        }
        if (outflow) {
          expect(outflow.from).toBe(id);
          const other = provinceCrossings(ctx, outflow.to).inflows.find((c) => c.from === id);
          expect(other).toEqual(outflow);
          for (const inn of inflows) expect(inn.heightM).toBeGreaterThan(outflow.heightM);
        } else {
          expect(node.down).toBe(-1);
        }
        for (const inn of inflows) expect(inn.heightM).toBeGreaterThan(node.repM);
      }
    }
  }, 60_000);

  it('a province network records its crossings with the shared numbers', () => {
    const ctx = ctxFor('cross-net', 'small');
    for (const id of sampleIds(ctx).slice(0, 6)) {
      const net = generateWaterNetwork(ctx, id);
      for (const x of net.crossings) {
        expect(crossingBetween(ctx, x.from, x.to)).toEqual({
          from: x.from,
          to: x.to,
          sM: x.sM,
          uM: x.uM,
          heightM: x.heightM,
          dischargeM3s: x.dischargeM3s,
          ephemeral: x.ephemeral,
        });
      }
    }
  });

  it('agrees on CELL_EPHEMERAL and carved SEG_DRY across province borders (#371)', () => {
    // Regression check for the exact crossing reported in #371 (small amber-reach: 1045 -> dst).
    // Before #371, 1045's outflow cell was flagged ephemeral while dst's inflow cell was perennial.
    const amber = ctxFor('amber-reach', 'small');
    const dstId = provinceIdAt(
      amber,
      Math.floor(amber.tilesAround0 / 3),
      0,
      amber.halfWidthM * 0.15,
    );
    const srcNet = generateWaterNetwork(amber, 1045);
    const dstNet = generateWaterNetwork(amber, dstId);
    const outX = srcNet.crossings.find((c) => c.dir === 1 && c.to === dstId);
    const inX = dstNet.crossings.find((c) => c.dir === 0 && c.from === 1045);
    expect(outX).toBeDefined();
    expect(inX).toBeDefined();
    if (outX && inX) {
      expect(outX.ephemeral).toBe(inX.ephemeral);
      expect(((srcNet.flags[outX.cell] as number) & CELL_EPHEMERAL) !== 0).toBe(outX.ephemeral);
      expect(((dstNet.flags[inX.cell] as number) & CELL_EPHEMERAL) !== 0).toBe(inX.ephemeral);
      const srcCarve = prepareProvince(amber, srcNet);
      const dstCarve = prepareProvince(amber, dstNet);
      const outSeg = findBorderSegment(amber, srcCarve, srcNet, outX.sM, outX.uM, 'end');
      const inSeg = findBorderSegment(amber, dstCarve, dstNet, inX.sM, inX.uM, 'start');
      expect(outSeg).toBeGreaterThanOrEqual(0);
      expect(inSeg).toBeGreaterThanOrEqual(0);
      expect(((srcCarve.flags[outSeg] as number) & SEG_DRY) !== 0).toBe(outX.ephemeral);
      expect(((dstCarve.flags[inSeg] as number) & SEG_DRY) !== 0).toBe(inX.ephemeral);
    }

    // Across all ring classes, outflow and inflow segments at every sampled crossing must agree,
    // and ephemeral inflows into dry provinces must stay ephemeral instead of flipping wet.
    let checked = 0;
    let sawEphemeral = false;
    let sawEphemeralIntoDry = false;
    let sawPerennial = false;
    for (const preset of CLASSES) {
      const ctx = ctxFor(`cross-eph-${preset}`, preset);
      const nets = new Map<number, WaterNetwork>();
      const getNet = (id: number): WaterNetwork => {
        let net = nets.get(id);
        if (!net) {
          net = generateWaterNetwork(ctx, id);
          nets.set(id, net);
        }
        return net;
      };
      for (const id of sampleIds(ctx)) {
        const fromNet = getNet(id);
        const out = fromNet.crossings.find((c) => c.dir === 1 && c.cell >= 0);
        if (!out) continue;
        const toNet = getNet(out.to);
        const inn = toNet.crossings.find((c) => c.dir === 0 && c.from === id && c.cell >= 0);
        if (!inn) continue;
        expect(inn.ephemeral).toBe(out.ephemeral);
        expect(((fromNet.flags[out.cell] as number) & CELL_EPHEMERAL) !== 0).toBe(out.ephemeral);

        const fromCarve = prepareProvince(ctx, fromNet);
        const toCarve = prepareProvince(ctx, toNet);
        const outSegIdx = findBorderSegment(ctx, fromCarve, fromNet, out.sM, out.uM, 'end');
        const inSegIdx = findBorderSegment(ctx, toCarve, toNet, inn.sM, inn.uM, 'start');
        expect(outSegIdx).toBeGreaterThanOrEqual(0);
        if (inSegIdx >= 0) {
          const outDry = ((fromCarve.flags[outSegIdx] as number) & SEG_DRY) !== 0;
          const inDry = ((toCarve.flags[inSegIdx] as number) & SEG_DRY) !== 0;
          expect(outDry).toBe(out.ephemeral);
          expect(inDry).toBe(out.ephemeral);
          checked++;
          if (out.ephemeral) {
            sawEphemeral = true;
            if (toNet.dry && ((toNet.flags[inn.cell] as number) & CELL_EPHEMERAL) !== 0) {
              sawEphemeralIntoDry = true;
            }
          } else {
            sawPerennial = true;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(sawEphemeral).toBe(true);
    expect(sawEphemeralIntoDry).toBe(true);
    expect(sawPerennial).toBe(true);
  }, 60_000);

  it('preserves fractional perennial inflow accounting between ring and lattice scales', () => {
    let checkedMixed = 0;
    for (const preset of CLASSES) {
      const ctx = ctxFor(`cross-mixed-${preset}`, preset);
      for (const id of sampleIds(ctx)) {
        const { inflows } = provinceCrossings(ctx, id);
        const mixed = inflows.filter((c) => {
          const pq = outflowPerennialDischarge(ctx, c.from);
          return pq > 1e-6 && pq < c.dischargeM3s - 1e-6;
        });
        if (mixed.length === 0) continue;
        const { build: b, crossings } = buildTree(ctx, id);
        if (b.node.cascadeQ > 0) continue;
        const isDry = b.node.rainMm < DRY_RAIN_MM;
        for (const c of crossings) {
          if (c.dir !== 0 || c.cell < 0) continue;
          const pq = outflowPerennialDischarge(ctx, c.from);
          if (!(pq > 1e-6 && pq < c.dischargeM3s - 1e-6)) continue;
          // Only check headwater inflow cells (area === 1, single inflow at this cell) so we
          // can assert the exact fractional perennial share against ring-scale accounting.
          const sameCellInflows = crossings.filter((x) => x.dir === 0 && x.cell === c.cell);
          if (sameCellInflows.length !== 1 || (b.area[c.cell] as number) !== 1) continue;
          if (b.down[c.cell] === DOWN_OUTFLOW) continue;
          const q = b.q[c.cell] as number;
          const qPer = b.qPerennial[c.cell] as number;
          const qExt = b.qExt[c.cell] as number;
          const localQ = q - qExt;
          const expectedPer = qExt * (pq / c.dischargeM3s) + (isDry ? 0 : localQ);
          expect(qPer).toBeCloseTo(expectedPer, 6);
          // Must strictly preserve the fractional share rather than rounding to 0 or full inflow.
          expect(qPer).toBeGreaterThan(isDry ? 0 : localQ);
          expect(qPer).toBeLessThan(q);
          checkedMixed++;
        }
      }
    }
    expect(checkedMixed).toBeGreaterThan(0);
  }, 60_000);
});

function findBorderSegment(
  ctx: ReturnType<typeof ringContext>,
  carve: ReturnType<typeof prepareProvince>,
  net: WaterNetwork,
  sM: number,
  uM: number,
  end: 'start' | 'end',
): number {
  const C = ctx.spec.circumferenceM;
  const targetU = uM - net.originU;
  for (let k = 0; k < carve.count; k++) {
    const x = (end === 'start' ? carve.ax[k] : carve.bx[k]) as number;
    const y = (end === 'start' ? carve.ay[k] : carve.by[k]) as number;
    if (Math.abs(y - targetU) > 1e-3) continue;
    let dx = net.originS + x - sM;
    dx -= Math.round(dx / C) * C;
    if (Math.abs(dx) < 1e-3) return k;
  }
  return -1;
}

describe('arid and wet provinces', () => {
  it('flags rivers in dry provinces as dry most of the time, and closed dry lakes as salty', () => {
    let dryChannels = 0;
    let checkedDry = 0;
    for (const name of ['dust-a', 'dust-b', 'dust-c', 'dust-d']) {
      const ctx = ctxFor(name, 'small');
      for (const id of sampleIds(ctx)) {
        const net = generateWaterNetwork(ctx, id);
        for (const l of net.lakes) {
          if ((l.flags & LAKE_CLOSED) !== 0) {
            expect(l.outletCell).toBe(-1);
            expect((l.flags & LAKE_SALTY) !== 0).toBe(net.dry);
          }
        }
        if (!net.dry) continue;
        checkedDry++;
        for (let c = 0; c < net.flags.length; c++) {
          const f = net.flags[c] as number;
          if ((f & (CELL_RIVER | CELL_STREAM)) !== 0 && (f & CELL_EPHEMERAL) !== 0) dryChannels++;
        }
      }
    }
    expect(checkedDry).toBeGreaterThan(0);
    expect(dryChannels).toBeGreaterThan(0);
  }, 60_000);
});

describe('features', () => {
  it('lists waterfalls, rapids and rim cascades inside the lattice', () => {
    const ctx = ctxFor('falls', 'small');
    const kinds = new Set<number>();
    for (const id of sampleIds(ctx)) {
      const net = generateWaterNetwork(ctx, id);
      for (const f of net.features) {
        kinds.add(f.kind);
        expect(f.dropM).toBeGreaterThan(0);
        expect(f.cell).toBeGreaterThanOrEqual(0);
        expect(f.cell).toBeLessThan(net.nx * net.ny);
        if (f.kind !== FEATURE_KIND.dryCascade) expect(f.dischargeM3s).toBeGreaterThan(0);
      }
    }
    expect(kinds.has(FEATURE_KIND.waterfall) || kinds.has(FEATURE_KIND.rapids)).toBe(true);
  }, 60_000);
});

describe('packing', () => {
  it('round-trips byte for byte, version first', () => {
    const ctx = ctxFor('pack', 'small');
    let sawTrue = false;
    let sawFalse = false;
    for (const id of sampleIds(ctx)) {
      const net = generateWaterNetwork(ctx, id);
      const buf = packNetwork(net);
      expect(new Uint8Array(buf)[0]).toBe(WATER_NETWORK_VERSION);
      const unpacked = unpackNetwork(buf);
      expect(unpacked.crossings).toEqual(net.crossings);
      for (const c of unpacked.crossings) {
        if (c.ephemeral) sawTrue = true;
        else sawFalse = true;
      }
      const again = packNetwork(unpacked);
      expect(new Uint8Array(again)).toEqual(new Uint8Array(buf));
    }
    expect(sawTrue).toBe(true);
    expect(sawFalse).toBe(true);
  });

  it('refuses another version and a wrong length', () => {
    const ctx = ctxFor('pack', 'small');
    const buf = packNetwork(generateWaterNetwork(ctx, sampleIds(ctx)[0] as number));
    const bad = buf.slice(0);
    new Uint8Array(bad)[0] = 99;
    expect(() => unpackNetwork(bad)).toThrow(/version/);
    expect(() => unpackNetwork(buf.slice(0, buf.byteLength - 4))).toThrow(/length/);
  });

  it('computes 4-byte aligned offsets without 32-bit overflow for large n (#645)', () => {
    const halfMax = 0x4000_0001; // 2 * n exceeds signed int32 max
    const L1 = packedNetworkLayout(halfMax);
    expect(L1.down).toBe(PACKED_NETWORK_HEADER_BYTES + halfMax + 3);
    expect(L1.end).toBe(L1.lakeIndex + 2 * halfMax + 2);
    expect(L1.end % 4).toBe(0);
    expect(L1.end).toBeGreaterThan(L1.lakeIndex);

    const maxGrid = 65535 * 65535; // max uint16 * uint16
    const L2 = packedNetworkLayout(maxGrid);
    expect(L2.down).toBe(PACKED_NETWORK_HEADER_BYTES + maxGrid + 3);
    expect(L2.end).toBe(L2.lakeIndex + 2 * maxGrid + 2);
    expect(L2.end % 4).toBe(0);
    expect(Number.isSafeInteger(L2.end)).toBe(true);

    expect(() => packedNetworkLayout(-1)).toThrow(RangeError);
    expect(() => packedNetworkLayout(Number.NaN)).toThrow(RangeError);
    expect(() => packedNetworkLayout(1.5)).toThrow(RangeError);
  });

  it('rejects out-of-bounds or odd lake polygon slices before allocating (#645)', () => {
    const buildHeaderWithOneLake = (polyFloats: number, start: number, count: number) => {
      const total = PACKED_NETWORK_HEADER_BYTES + PACKED_LAKE_BYTES + polyFloats * 4;
      const buf = new ArrayBuffer(total);
      const v = new DataView(buf);
      v.setUint8(0, WATER_NETWORK_VERSION);
      v.setUint16(28, 0, true); // nx = 0
      v.setUint16(30, 0, true); // ny = 0
      v.setUint32(40, 1, true); // nl = 1
      v.setUint32(48, polyFloats, true);
      const lakeAt = PACKED_NETWORK_HEADER_BYTES;
      v.setUint32(lakeAt + 16, start, true);
      v.setUint32(lakeAt + 20, count, true);
      return buf;
    };

    // Valid empty lake with 4 polygon floats (2 vertices).
    expect(unpackNetwork(buildHeaderWithOneLake(4, 0, 4)).lakes[0]?.polygon.length).toBe(4);
    // Odd total polyFloats in header.
    expect(() => unpackNetwork(buildHeaderWithOneLake(3, 0, 2))).toThrow(RangeError);
    // Huge count with empty polygon table must throw before Float32Array allocation.
    expect(() => unpackNetwork(buildHeaderWithOneLake(0, 0, 0xffff_ffff))).toThrow(RangeError);
    // Out-of-bounds slice (start + count > polyFloats).
    expect(() => unpackNetwork(buildHeaderWithOneLake(4, 2, 4))).toThrow(RangeError);
    // Start overflow (start = 0xffffffff, count = 2).
    expect(() => unpackNetwork(buildHeaderWithOneLake(4, 0xffff_ffff, 2))).toThrow(RangeError);
    // Odd lake polygon float count (not (s, u) pairs).
    expect(() => unpackNetwork(buildHeaderWithOneLake(4, 0, 3))).toThrow(RangeError);
  });

  it('rejects non-ArrayBuffer inputs and invalid/non-finite header geometry in unpackNetwork (#861)', () => {
    const ctx = ctxFor('pack-geom-guards', 'bishop');
    const sampleBuf = packNetwork(generateWaterNetwork(ctx, sampleIds(ctx)[0] as number));

    expect(() => unpackNetwork(null as unknown as ArrayBuffer)).toThrow(RangeError);

    const zeroCell = sampleBuf.slice(0);
    new DataView(zeroCell).setFloat32(24, 0, true);
    expect(() => unpackNetwork(zeroCell)).toThrow(RangeError);

    const negCell = sampleBuf.slice(0);
    new DataView(negCell).setFloat32(24, -100, true);
    expect(() => unpackNetwork(negCell)).toThrow(RangeError);

    const nanOriginS = sampleBuf.slice(0);
    new DataView(nanOriginS).setFloat64(8, Number.NaN, true);
    expect(() => unpackNetwork(nanOriginS)).toThrow(RangeError);

    const infOriginU = sampleBuf.slice(0);
    new DataView(infOriginU).setFloat64(16, Number.POSITIVE_INFINITY, true);
    expect(() => unpackNetwork(infOriginU)).toThrow(RangeError);
  });

  it('rejects out-of-range dimensions, invalid geometry, short buffers, and odd lake polygons in packNetwork (#1195)', () => {
    const ctx = ctxFor('pack-input-guards', 'small');
    const valid = generateWaterNetwork(ctx, sampleIds(ctx)[0] as number);

    expect(() => packNetwork({ ...valid, nx: 65_536 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, ny: -1 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, nx: 1.5 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, cellM: 0 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, originS: Number.NaN })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, originU: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, flags: new Uint8Array(0) })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, lakeIndex: new Uint16Array(0) })).toThrow(RangeError);
    expect(() =>
      packNetwork({
        ...valid,
        lakes: [
          {
            levelM: 10,
            areaM2: 1000,
            maxDepthM: 5,
            outletCell: -1,
            cellCount: 1,
            flags: 0,
            polygon: new Float32Array([0, 1, 2]),
          },
        ],
      }),
    ).toThrow(RangeError);

    // Nullish network/fields, invalid provinceId, float32 cellM underflow/overflow, and detached buffers throw RangeError.
    expect(() => packNetwork(null as unknown as WaterNetwork)).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, provinceId: -1 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, provinceId: 1.5 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, cellM: 1e-46 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, cellM: 1e40 })).toThrow(RangeError);
    expect(() => packNetwork({ ...valid, flags: null as unknown as Uint8Array })).toThrow(
      RangeError,
    );
    expect(() =>
      packNetwork({ ...valid, crossings: null as unknown as WaterNetwork['crossings'] }),
    ).toThrow(RangeError);
    expect(() =>
      packNetwork({
        ...valid,
        lakes: [
          {
            levelM: 10,
            areaM2: 1000,
            maxDepthM: 5,
            outletCell: -1,
            cellCount: 1,
            flags: 0,
            polygon: null as unknown as Float32Array,
          },
        ],
      }),
    ).toThrow(RangeError);
    const detachable = packNetwork(valid) as ArrayBuffer & { transfer?: () => ArrayBuffer };
    if (typeof detachable.transfer === 'function') {
      detachable.transfer();
      expect(() => unpackNetwork(detachable)).toThrow(RangeError);
    }
  });

  it('guards crossings, cache keys, feature foot/OOB bounds, and terminal lake edge cases', () => {
    const ctx = ctxFor('water-network-guards', 'small');

    // Crossings and network entrypoints validate ctx & provinceId cleanly without polluting cache.
    expect(crossingBetween(null as never, 0, 1)).toBeNull();
    expect(crossingBetween(ctx, -1, 0)).toBeNull();
    expect(crossingBetween(ctx, 1.5, 0)).toBeNull();
    expect(provinceCrossings(null as never, 0)).toEqual({ inflows: [], outflow: null });
    expect(provinceCrossings(ctx, -1)).toEqual({ inflows: [], outflow: null });
    expect(() => generateWaterNetwork(null as never, 0)).toThrow(RangeError);
    expect(() => generateWaterNetwork(ctx, -1)).toThrow(RangeError);
    expect(() => generateWaterNetwork(ctx, Number.NaN)).toThrow(RangeError);
    expect(() => packedWaterNetwork(null as never, 0)).toThrow(RangeError);
    expect(() => packedWaterNetwork(ctx, 1.5)).toThrow(RangeError);

    // evaporationM guards NaN/Infinity cleanly instead of returning NaN.
    expect(evaporationM(Number.NaN)).toBe(2.2);
    expect(evaporationM(Number.POSITIVE_INFINITY)).toBe(2.2);

    // findFeatures guards nullish/empty Build, OOB crossing/cascade cells, and d < 0 without leaking NaN.
    expect(findFeatures(null as never, [], -1)).toEqual([]);
    const built = buildTree(ctx, sampleIds(ctx)[0] as number);
    const oobCrossings = [
      {
        dir: 0 as const,
        from: 0,
        to: 1,
        cell: built.build.n + 50,
        sM: 0,
        uM: 0,
        heightM: 5000,
        dischargeM3s: 100,
        ephemeral: false,
      },
    ];
    const feats = findFeatures(built.build, oobCrossings, built.build.n + 10);
    for (const f of feats) {
      expect(Number.isFinite(f.dropM)).toBe(true);
      expect(Number.isFinite(f.sRelM)).toBe(true);
      expect(Number.isFinite(f.uRelM)).toBe(true);
    }

    // terminalLakesTs and finishLakes guard empty/degenerate basins and nullish Build safely.
    expect(() =>
      terminalLakesTs({
        ...built.build,
        basins: [
          { start: 3, end: 3, seed: 0 },
          { start: 0, end: 1, seed: -1 },
        ],
      }),
    ).not.toThrow();
    expect(finishLakes(null as never)).toEqual({ lakes: [], lakeIndex: new Uint16Array(0) });
  });
});

describe('genWaterNetwork job', () => {
  it('is discovered by the worker and answers with a copy of the cached bytes', async () => {
    expect([...discoverJobHandlers().keys()]).toContain('genWaterNetwork');
    clearWaterNetworkCache();
    const ctx = ctxFor('job', 'small');
    const id = sampleIds(ctx)[1] as number;
    const job: Extract<GenJob, { kind: 'genWaterNetwork' }> = {
      kind: 'genWaterNetwork',
      ringKey: ctx.ringKey,
      provinceId: id,
    };
    const out = await jobHandler.handle(ctx, job);
    expect(out.result.kind).toBe('waterNetwork');
    expect(out.result.provinceId).toBe(id);
    expect(out.result.byteLength).toBe(out.result.data.byteLength);
    expect(out.transfer).toEqual([out.result.data]);
    const cached = packedWaterNetwork(ctx, id);
    expect(cached).not.toBe(out.result.data);
    expect(new Uint8Array(cached)).toEqual(new Uint8Array(out.result.data));
  });
});

describe('budget', () => {
  // Real budget: BUDGETS.waterNetworkMs (50 ms) per province in a worker; held by `pnpm bench`.
  // Fails only at ten times that (AGENTS.md rule 9).
  it('one province in well under ten times the budget', async () => {
    for (const preset of CLASSES) {
      const ctx = ctxFor(`bench-${preset}`, preset);
      const ids = sampleIds(ctx).slice(0, 4);
      generateWaterNetwork(ctx, ids[0] as number); // ring-scale graph and JIT warm-up
      const m = await measureBudget(
        () => {
          for (const id of ids) generateWaterNetwork(ctx, id);
        },
        { rounds: 3, warmups: 0, pauseMs: 5 },
      );
      const ms = m.ms / ids.length;
      const normMs = m.normalisedMs / ids.length;
      console.log(
        `water network ${preset}: ${ms.toFixed(1)} ms (${normMs.toFixed(1)} ms norm, runner ${m.runnerFactor.toFixed(2)}) per province (budget ${BUDGETS.waterNetworkMs})`,
      );
      expect(normMs).toBeLessThan(10 * BUDGETS.waterNetworkMs);
    }
  }, 120_000);
});
