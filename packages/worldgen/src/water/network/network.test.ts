// Invariants of the river and lake network (task worldgen-water-network, step 1).
import { BUDGETS, type GenJob } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { discoverJobHandlers } from '../../worker.ts';
import { jobHandler } from '../job.ts';
import { crossingBetween, provinceCrossings } from './crossings.ts';
import { FEATURE_KIND } from './features.ts';
import { LAKE_CLOSED, LAKE_SALTY } from './lakes.ts';
import { clearWaterNetworkCache, generateWaterNetwork, packedWaterNetwork } from './network.ts';
import { packNetwork, unpackNetwork, WATER_NETWORK_VERSION } from './pack.ts';
import { provinceCellOf, provinceIdAt, provinceIdOf, provinceNode } from './province.ts';
import {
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
        });
      }
    }
  });
});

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
    for (const id of sampleIds(ctx).slice(0, 4)) {
      const buf = packNetwork(generateWaterNetwork(ctx, id));
      expect(new Uint8Array(buf)[0]).toBe(WATER_NETWORK_VERSION);
      const again = packNetwork(unpackNetwork(buf));
      expect(new Uint8Array(again)).toEqual(new Uint8Array(buf));
    }
  });

  it('refuses another version and a wrong length', () => {
    const ctx = ctxFor('pack', 'small');
    const buf = packNetwork(generateWaterNetwork(ctx, sampleIds(ctx)[0] as number));
    const bad = buf.slice(0);
    new Uint8Array(bad)[0] = 99;
    expect(() => unpackNetwork(bad)).toThrow(/version/);
    expect(() => unpackNetwork(buf.slice(0, buf.byteLength - 4))).toThrow(/length/);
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
  it('one province in well under ten times the budget', () => {
    for (const preset of CLASSES) {
      const ctx = ctxFor(`bench-${preset}`, preset);
      const ids = sampleIds(ctx).slice(0, 4);
      generateWaterNetwork(ctx, ids[0] as number); // ring-scale graph and JIT warm-up
      const t0 = performance.now();
      for (const id of ids) generateWaterNetwork(ctx, id);
      const ms = (performance.now() - t0) / ids.length;
      console.log(
        `water network ${preset}: ${ms.toFixed(1)} ms per province (budget ${BUDGETS.waterNetworkMs})`,
      );
      expect(ms).toBeLessThan(10 * BUDGETS.waterNetworkMs);
    }
  }, 120_000);
});
