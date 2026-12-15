// Invariants, crossing agreement, end-to-end carving, determinism and budgets for the
// nested fine drainage lattice on orbital, tuned and great rings (design 35, issue #340).
import {
  BUDGETS,
  floorMod,
  TILE_BASE_M,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  WATER_KIND_IDS,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { heightAt } from '../../terrain/layers.ts';
import { generateTile } from '../../terrain/tile.ts';
import type { ProvinceCarve } from '../carve/prepare.ts';
import { carveInSet, createCarveSet, emptyWaterInfo } from '../carve/valley.ts';
import { provinceCrossings } from '../network/crossings.ts';
import { LAKE_CLOSED, LAKE_EPHEMERAL, LAKE_SALTY } from '../network/lakes.ts';
import { generateWaterNetwork } from '../network/network.ts';
import { provinceIdAt } from '../network/province.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_OUTLET,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  DOWN_NONE,
  DOWN_OUTFLOW,
  downIndex,
  latticeCellM,
} from '../network/tree.ts';
import { createWater } from '../water-at.ts';
import {
  clearFineCarveCache,
  createFineCarveGrid,
  fineBlockCacheKey,
  fineBlockEdgeM,
  fineCarveBlockAt,
  gatherFineCarves,
  prepareSubLattice,
} from './carve.ts';
import {
  buildSubLattice,
  cachedSubLattice,
  cellIndexAt,
  clearFineLatticeCache,
  fineLeafCellM,
  fineNestingDepth,
  fineSubLatticeAt,
  internalCrossing,
  type LatticeGrid,
  MAX_FINE_CELL_M,
  needsFineLattice,
  networkAsGrid,
  resolveCoarseCell,
  type SubLattice,
  subDivForCellM,
} from './sublattice.ts';

const LARGE_PRESETS = ['orbital', 'tuned', 'great'] as const;

// Share one RingContext per preset across tests so the ring-scale province graph is built
// once per preset instead of repeatedly (keeps CI runtime well inside budget).
const sharedCtx = new Map<string, RingContext>();
function getCtx(preset: string): RingContext {
  let ctx = sharedCtx.get(preset);
  if (!ctx) {
    ctx = ringContext(ringSpecFromName(`fine-${preset}`, presets[preset]).spec);
    sharedCtx.set(preset, ctx);
  }
  return ctx;
}

function checkSubTree(sub: SubLattice): void {
  const n = sub.nx * sub.ny;
  expect(sub.nx).toBe(sub.subDiv);
  expect(sub.ny).toBe(sub.subDiv);
  for (let c = 0; c < n; c++) {
    const f = sub.flags[c] as number;
    if ((f & CELL_IN) === 0) {
      expect(sub.down[c]).toBe(DOWN_NONE);
      continue;
    }
    let at = c;
    let steps = 0;
    while (((sub.flags[at] as number) & CELL_OUTLET) === 0) {
      const d = downIndex(sub, at);
      expect(d, `sub-cell ${at} in ${sub.pathKey} has no downstream cell`).toBeGreaterThanOrEqual(
        0,
      );
      expect((sub.flags[d] as number) & CELL_IN).toBe(CELL_IN);
      expect(sub.levelM[d] as number).toBeLessThanOrEqual(sub.levelM[at] as number);
      at = d;
      if (++steps > n) throw new Error(`cycle in sub-lattice ${sub.pathKey}`);
    }
    expect(sub.down[at] === DOWN_NONE || sub.down[at] === DOWN_OUTFLOW).toBe(true);
  }
  const outflow = sub.crossings.find((x) => x.dir === 1);
  for (const x of sub.crossings) {
    if (x.cell < 0) continue;
    if (x.dir === 1) {
      expect(sub.down[x.cell]).toBe(DOWN_OUTFLOW);
      expect(sub.levelM[x.cell]).toBe(Math.fround(x.heightM));
      expect(sub.dischargeM3s[x.cell]).toBe(Math.fround(x.dischargeM3s));
      if (((sub.flags[x.cell] as number) & (CELL_RIVER | CELL_STREAM)) !== 0) {
        expect(((sub.flags[x.cell] as number) & CELL_EPHEMERAL) !== 0).toBe(x.ephemeral);
      }
      if (x.provinceBorder) {
        expect((sub.flags[x.cell] as number) & (CELL_RIVER | CELL_STREAM)).not.toBe(0);
      }
    } else {
      expect(sub.levelM[x.cell] as number).toBeLessThanOrEqual(Math.fround(x.heightM));
      if (outflow) {
        expect(x.heightM).toBeGreaterThanOrEqual(outflow.heightM);
      }
    }
  }
}

/** Pick several in-province land cells that drain to another cell (cardinal and diagonal). */
function findDrainingCells(
  grid: LatticeGrid,
  limit = 6,
): { from: number; to: number; diag: boolean }[] {
  const out: { from: number; to: number; diag: boolean }[] = [];
  const n = grid.nx * grid.ny;
  let wantDiag = false;
  for (let pass = 0; pass < 2 && out.length < limit; pass++) {
    for (let c = 0; c < n && out.length < limit; c++) {
      const f = grid.flags[c] as number;
      if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
      const code = grid.down[c] as number;
      if (code >= 8) continue;
      const diag = (code & 1) === 1;
      if (pass === 0 && diag !== wantDiag) continue;
      const d = downIndex(grid, c);
      if (d < 0) continue;
      const fd = grid.flags[d] as number;
      if ((fd & CELL_IN) === 0 || (fd & CELL_SEA) !== 0) continue;
      if (out.some((e) => e.from === c)) continue;
      out.push({ from: c, to: d, diag });
      wantDiag = !wantDiag;
    }
  }
  return out;
}

describe('nested fine lattice geometry & scale selection (#340)', () => {
  it('leaves small and bishop untouched and refines orbital, tuned and great to 1–4 km', () => {
    for (const preset of ['small', 'bishop'] as const) {
      const ctx = getCtx(preset);
      expect(needsFineLattice(ctx)).toBe(false);
      expect(fineNestingDepth(ctx)).toBe(0);
      expect(fineLeafCellM(ctx)).toBeLessThanOrEqual(MAX_FINE_CELL_M);
      expect(fineSubLatticeAt(ctx, 10, 12, 0)).toBeNull();
    }

    for (const preset of LARGE_PRESETS) {
      const ctx = getCtx(preset);
      expect(latticeCellM(ctx)).toBeGreaterThan(MAX_FINE_CELL_M);
      expect(needsFineLattice(ctx)).toBe(true);
      expect(fineNestingDepth(ctx)).toBeGreaterThanOrEqual(1);
      const leafM = fineLeafCellM(ctx);
      expect(leafM).toBeGreaterThanOrEqual(1024);
      expect(leafM).toBeLessThanOrEqual(MAX_FINE_CELL_M);
      // Leaf block edge divides circumferenceM evenly (CIRC_QUANTUM_M = 262,144 m).
      const blockM = fineBlockEdgeM(ctx);
      expect(ctx.spec.circumferenceM % blockM).toBe(0);
    }

    expect(subDivForCellM(2048)).toBe(1);
    expect(subDivForCellM(4096)).toBe(1);
    expect(subDivForCellM(8192)).toBe(8);
    expect(subDivForCellM(16384)).toBe(8);
    expect(subDivForCellM(32768)).toBe(8);
    expect(subDivForCellM(65536)).toBe(16);
    expect(subDivForCellM(131072)).toBe(8);
    expect(subDivForCellM(8388608)).toBe(16);
  });
});

describe('nested drainage tree invariants across orbital, tuned and great', () => {
  for (const preset of LARGE_PRESETS) {
    it(`every sub-cell reaches an outlet with monotonic levels down to 2 km (${preset})`, () => {
      const ctx = getCtx(preset);
      const provId = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
      const root = networkAsGrid(generateWaterNetwork(ctx, provId));
      const pairs = findDrainingCells(root, 4);
      expect(pairs.length).toBeGreaterThan(0);

      let leafCount = 0;
      let leafChannels = 0;
      for (const { from } of pairs) {
        let cur: LatticeGrid = root;
        let idx = from;
        while (cur.cellM > MAX_FINE_CELL_M) {
          const sub = buildSubLattice(ctx, cur, idx);
          checkSubTree(sub);
          cur = sub;
          const out = sub.crossings.find((x) => x.dir === 1);
          idx = out && out.cell >= 0 ? out.cell : Math.floor((sub.nx * sub.ny) / 2);
        }
        expect(cur.cellM).toBeLessThanOrEqual(MAX_FINE_CELL_M);
        expect(cur.cellM).toBeGreaterThanOrEqual(1024);
        leafCount++;
        for (let c = 0; c < cur.flags.length; c++) {
          if (((cur.flags[c] as number) & (CELL_RIVER | CELL_STREAM)) !== 0) leafChannels++;
        }
      }
      expect(leafCount).toBe(pairs.length);
      expect(leafChannels).toBeGreaterThan(0);
    }, 60_000);
  }
});

describe('boundary crossing agreement (cardinal, diagonal, wrap & province borders)', () => {
  for (const preset of LARGE_PRESETS) {
    it(`adjacent cells agree bit for bit on shared crossings (${preset})`, () => {
      const ctx = getCtx(preset);
      const provId = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 4), 10, ctx.halfWidthM * 0.2);
      const root = networkAsGrid(generateWaterNetwork(ctx, provId));
      const pairs = findDrainingCells(root, 6);
      expect(pairs.length).toBeGreaterThan(0);

      for (const { from, to } of pairs) {
        const outFrom = internalCrossing(ctx, root, from, to, 1);
        const inTo = internalCrossing(ctx, root, from, to, 0);
        expect(inTo.sM).toBe(outFrom.sM);
        expect(inTo.uM).toBe(outFrom.uM);
        expect(inTo.heightM).toBe(outFrom.heightM);
        expect(inTo.dischargeM3s).toBe(outFrom.dischargeM3s);
        expect(inTo.ephemeral).toBe(outFrom.ephemeral);
        expect(inTo.tag).toBe(outFrom.tag);

        const subFrom = cachedSubLattice(ctx, root, from);
        const subTo = cachedSubLattice(ctx, root, to);
        const leave = subFrom.crossings.find((x) => x.dir === 1 && x.tag === outFrom.tag);
        const enter = subTo.crossings.find((x) => x.dir === 0 && x.tag === outFrom.tag);
        expect(leave).toBeDefined();
        expect(enter).toBeDefined();
        if (!leave || !enter) throw new Error('unreachable');

        expect(enter.sM).toBe(leave.sM);
        expect(enter.uM).toBe(leave.uM);
        expect(enter.heightM).toBe(leave.heightM);
        expect(enter.dischargeM3s).toBe(leave.dischargeM3s);
        expect(enter.ephemeral).toBe(leave.ephemeral);
        expect(subFrom.levelM[leave.cell]).toBe(Math.fround(leave.heightM));
        expect(subTo.levelM[enter.cell] as number).toBeLessThanOrEqual(Math.fround(enter.heightM));

        // Verify recursive leaf crossing continuity all the way down to 2 km.
        let curFrom: SubLattice = subFrom;
        let curTo: SubLattice = subTo;
        let leafLeave = leave;
        let leafEnter = enter;
        while (curFrom.cellM > MAX_FINE_CELL_M) {
          curFrom = cachedSubLattice(ctx, curFrom, leafLeave.cell);
          curTo = cachedSubLattice(ctx, curTo, leafEnter.cell);
          const nextLeave = curFrom.crossings.find((x) => x.dir === 1 && x.tag === outFrom.tag);
          const nextEnter = curTo.crossings.find((x) => x.dir === 0 && x.tag === outFrom.tag);
          expect(nextLeave).toBeDefined();
          expect(nextEnter).toBeDefined();
          if (!nextLeave || !nextEnter) throw new Error('unreachable');
          leafLeave = nextLeave;
          leafEnter = nextEnter;
          expect(leafEnter.sM).toBe(leafLeave.sM);
          expect(leafEnter.uM).toBe(leafLeave.uM);
          expect(leafEnter.heightM).toBe(leafLeave.heightM);
          expect(leafEnter.dischargeM3s).toBe(leafLeave.dischargeM3s);
          expect(curFrom.levelM[leafLeave.cell]).toBe(Math.fround(leafLeave.heightM));
          expect(curTo.levelM[leafEnter.cell] as number).toBeLessThanOrEqual(
            Math.fround(leafEnter.heightM),
          );
        }
      }
    }, 60_000);
  }

  it('preserves province border crossings bit for bit down to 2 km leaves on orbital, tuned and great', () => {
    for (const preset of LARGE_PRESETS) {
      const ctx = getCtx(preset);
      let checked = 0;
      for (let k = 0; k < 12 && checked < 2; k++) {
        const id = provinceIdAt(
          ctx,
          Math.floor((ctx.tilesAround0 * (k + 0.25)) / 12),
          0,
          ctx.halfWidthM * 0.25,
        );
        const { outflow } = provinceCrossings(ctx, id);
        if (!outflow) continue;
        const netA = networkAsGrid(generateWaterNetwork(ctx, outflow.from));
        const netB = networkAsGrid(generateWaterNetwork(ctx, outflow.to));
        const tag = `prov:${outflow.from}->${outflow.to}`;
        const xA0 = netA.crossings.find((x) => x.dir === 1 && x.tag === tag);
        const xB0 = netB.crossings.find((x) => x.dir === 0 && x.tag === tag);
        if (!xA0 || !xB0 || xA0.cell < 0 || xB0.cell < 0) continue;

        let curA: LatticeGrid = netA;
        let curB: LatticeGrid = netB;
        let xA = xA0;
        let xB = xB0;
        while (curA.cellM > MAX_FINE_CELL_M) {
          curA = cachedSubLattice(ctx, curA, xA.cell);
          curB = cachedSubLattice(ctx, curB, xB.cell);
          const nA = curA.crossings.find((x) => x.dir === 1 && x.tag === tag);
          const nB = curB.crossings.find((x) => x.dir === 0 && x.tag === tag);
          expect(nA).toBeDefined();
          expect(nB).toBeDefined();
          if (!nA || !nB) throw new Error('unreachable');
          xA = nA;
          xB = nB;
        }
        expect(curA.cellM).toBeLessThanOrEqual(MAX_FINE_CELL_M);
        expect(curB.cellM).toBeLessThanOrEqual(MAX_FINE_CELL_M);
        expect(xA.sM).toBe(xB.sM);
        expect(xA.uM).toBe(xB.uM);
        expect(xA.heightM).toBe(xB.heightM);
        expect(xA.dischargeM3s).toBe(xB.dischargeM3s);
        expect(xA.ephemeral).toBe(xB.ephemeral);
        expect(curA.levelM[xA.cell]).toBe(Math.fround(xA.heightM));
        expect(curB.levelM[xB.cell] as number).toBeLessThanOrEqual(Math.fround(xB.heightM));
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    }
  }, 60_000);

  it('resolves and gathers leaf blocks seamlessly across the s = 0 wrap seam', () => {
    for (const preset of LARGE_PRESETS) {
      const ctx = getCtx(preset);
      const u = ctx.halfWidthM * 0.1;
      const west = fineSubLatticeAt(ctx, ctx.tilesAround0 - 1, 63, u);
      const east = fineSubLatticeAt(ctx, 0, 1, u);
      expect(west).not.toBeNull();
      expect(east).not.toBeNull();
      if (!west || !east) throw new Error('unreachable');
      expect(west.cellM).toBeLessThanOrEqual(MAX_FINE_CELL_M);
      expect(east.cellM).toBeLessThanOrEqual(MAX_FINE_CELL_M);

      // Both sides of s = 0 gather the exact same spanning blocks in the exact same order.
      const blocksWest: ProvinceCarve[] = [];
      const blocksEast: ProvinceCarve[] = [];
      gatherFineCarves(ctx, ctx.spec.circumferenceM - 32, 32, u - 32, u + 32, blocksWest);
      gatherFineCarves(ctx, 32, 32, u - 32, u + 32, blocksEast);
      expect(blocksWest.length).toBeGreaterThan(0);
      expect(blocksEast.length).toBe(blocksWest.length);
      expect(blocksEast.map((b) => b.originS)).toEqual(blocksWest.map((b) => b.originS));
    }
  }, 60_000);

  it('keeps an ephemeral inflow dry when entering a wet parent cell (#371 alignment)', () => {
    const ctx = getCtx('orbital');
    const provId = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
    const root = networkAsGrid(generateWaterNetwork(ctx, provId));
    // Pick an inland high-elevation cell well above sea level so the inflow trunk flows over land.
    let cellIdx = -1;
    for (let c = 0; c < root.flags.length; c++) {
      const f = root.flags[c] as number;
      if (
        (f & CELL_IN) !== 0 &&
        (f & (CELL_SEA | CELL_LAKE)) === 0 &&
        (root.levelM[c] as number) > 100
      ) {
        cellIdx = c;
        break;
      }
    }
    expect(cellIdx).toBeGreaterThanOrEqual(0);

    // Construct a wet (!dry) parent grid view with no other inflows into `cellIdx`, receiving
    // a large ephemeral inflow and leaving via an ephemeral outflow, verifying CELL_EPHEMERAL
    // holds without `parent.dry`.
    const ci = cellIdx % root.nx;
    const cj = Math.floor(cellIdx / root.nx);
    const sIn = floorMod(root.originS + (ci + 0.25) * root.cellM, ctx.spec.circumferenceM);
    const uIn = root.originU + (cj + 0.25) * root.cellM;
    const sOut = floorMod(root.originS + (ci + 0.75) * root.cellM, ctx.spec.circumferenceM);
    const uOut = root.originU + (cj + 0.75) * root.cellM;
    const baseH = root.levelM[cellIdx] as number;
    const cleanDown = new Uint8Array(root.down).fill(DOWN_NONE);
    cleanDown[cellIdx] = DOWN_OUTFLOW;
    const syntheticParent: LatticeGrid = {
      ...root,
      dry: false,
      rainMm: 600,
      down: cleanDown,
      crossings: [
        {
          sM: sIn,
          uM: uIn,
          heightM: Math.fround(baseH + 5),
          dischargeM3s: 5000,
          perennialM3s: 0,
          ephemeral: true,
          dir: 0,
          cell: cellIdx,
          provinceBorder: true,
          tag: 'synthetic:in',
        },
        {
          sM: sOut,
          uM: uOut,
          heightM: Math.fround(baseH - 5),
          dischargeM3s: 5000,
          perennialM3s: 0,
          ephemeral: true,
          dir: 1,
          cell: cellIdx,
          provinceBorder: true,
          tag: 'synthetic:out',
        },
      ],
    };

    const sub = buildSubLattice(ctx, syntheticParent, cellIdx);
    const inX = sub.crossings.find((x) => x.tag === 'synthetic:in');
    const outX = sub.crossings.find((x) => x.tag === 'synthetic:out');
    expect(inX).toBeDefined();
    expect(outX).toBeDefined();
    if (!inX || !outX) throw new Error('unreachable');
    expect(((sub.flags[outX.cell] as number) & CELL_EPHEMERAL) !== 0).toBe(true);
    // Walk from inX.cell to outX.cell; every non-sea/non-lake channel cell along the ephemeral
    // trunk must carry CELL_EPHEMERAL even though parent.dry is false.
    let at = inX.cell;
    let checked = 0;
    while (at >= 0 && checked < sub.nx * sub.ny) {
      const fl = sub.flags[at] as number;
      if ((fl & (CELL_RIVER | CELL_STREAM)) !== 0) {
        expect((fl & CELL_EPHEMERAL) !== 0).toBe(true);
        checked++;
      }
      if (at === outX.cell) break;
      at = downIndex(sub, at);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('preserves fractional perennial discharge across mixed inflows and recursive levels', () => {
    const ctx = getCtx('great');
    const provId = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
    const root = networkAsGrid(generateWaterNetwork(ctx, provId), ctx);
    let cellIdx = -1;
    for (let c = 0; c < root.flags.length; c++) {
      const f = root.flags[c] as number;
      if (
        (f & CELL_IN) !== 0 &&
        (f & (CELL_SEA | CELL_LAKE)) === 0 &&
        (root.levelM[c] as number) > 100
      ) {
        cellIdx = c;
        break;
      }
    }
    expect(cellIdx).toBeGreaterThanOrEqual(0);

    // Mixed-source regression (matching network.test.ts:291): 100 m³/s with 51 perennial
    // (ephemeral=false) + 50 m³/s with 0 perennial (ephemeral=true) entering the same sub-cell
    // of an arid parent -> 51 / 150 = 0.34 < 0.5 -> must remain CELL_EPHEMERAL and preserve the
    // fractional perennial share through a further recursive refinement step.
    const ci = cellIdx % root.nx;
    const cj = Math.floor(cellIdx / root.nx);
    const sIn = floorMod(root.originS + (ci + 0.25) * root.cellM, ctx.spec.circumferenceM);
    const uIn = root.originU + (cj + 0.25) * root.cellM;
    const sOut = floorMod(root.originS + (ci + 0.75) * root.cellM, ctx.spec.circumferenceM);
    const uOut = root.originU + (cj + 0.75) * root.cellM;
    const baseH = root.levelM[cellIdx] as number;
    const cleanDown = new Uint8Array(root.down).fill(DOWN_NONE);
    cleanDown[cellIdx] = DOWN_OUTFLOW;
    const syntheticParent: LatticeGrid = {
      ...root,
      dry: true,
      rainMm: 10,
      down: cleanDown,
      crossings: [
        {
          sM: sIn,
          uM: uIn,
          heightM: Math.fround(baseH + 10),
          dischargeM3s: 100,
          perennialM3s: 51,
          ephemeral: false,
          dir: 0,
          cell: cellIdx,
          provinceBorder: true,
          tag: 'mixed:a',
        },
        {
          sM: sIn,
          uM: uIn,
          heightM: Math.fround(baseH + 10),
          dischargeM3s: 50,
          perennialM3s: 0,
          ephemeral: true,
          dir: 0,
          cell: cellIdx,
          provinceBorder: true,
          tag: 'mixed:b',
        },
        {
          sM: sOut,
          uM: uOut,
          heightM: Math.fround(baseH - 10),
          dischargeM3s: 150,
          perennialM3s: 51,
          ephemeral: true,
          dir: 1,
          cell: cellIdx,
          provinceBorder: true,
          tag: 'mixed:out',
        },
      ],
    };

    const sub = buildSubLattice(ctx, syntheticParent, cellIdx);
    const inA = sub.crossings.find((x) => x.tag === 'mixed:a');
    expect(inA).toBeDefined();
    if (!inA || inA.cell < 0) throw new Error('unreachable');
    const c = inA.cell;
    // Total discharge at c is ~150 (+ tiny arid runoff), perennial is ~51 -> < 50% -> ephemeral.
    expect(((sub.flags[c] as number) & CELL_EPHEMERAL) !== 0).toBe(true);
    const q = sub.dischargeM3s[c] as number;
    const qp = sub.perennialM3s[c] as number;
    expect(qp).toBeGreaterThan(40);
    expect(qp).toBeLessThan(0.5 * q);

    // Downstream internal crossing from `c` carries the fractional perennialM3s to the next depth.
    const next = downIndex(sub, c);
    if (next >= 0) {
      const ix = internalCrossing(ctx, sub, c, next, 0);
      expect(ix.perennialM3s).toBeCloseTo(qp, 2);
      expect(ix.ephemeral).toBe(true);
    }
  });

  it('inherits closed salty lake flags during refinement so waterAt keeps standing water', () => {
    const ctx = getCtx('orbital');
    const provId = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
    const root = networkAsGrid(generateWaterNetwork(ctx, provId), ctx);
    let cellIdx = -1;
    for (let c = 0; c < root.flags.length; c++) {
      const f = root.flags[c] as number;
      const uCell = root.originU + (Math.floor(c / root.nx) + 0.5) * root.cellM;
      if (
        Math.abs(uCell) < ctx.halfWidthM * 0.5 &&
        (f & CELL_IN) !== 0 &&
        (f & (CELL_SEA | CELL_LAKE)) === 0 &&
        (root.levelM[c] as number) > 50
      ) {
        cellIdx = c;
        break;
      }
    }
    expect(cellIdx).toBeGreaterThanOrEqual(0);

    // Mark cellIdx as a closed salty arid lake sitting above every sub-cell's ground.
    const lakeH = Math.fround(5000);
    const flags = new Uint8Array(root.flags);
    flags[cellIdx] = CELL_IN | CELL_LAKE | CELL_OUTLET;
    const levelM = new Float32Array(root.levelM);
    levelM[cellIdx] = lakeH;
    const down = new Uint8Array(root.down).fill(DOWN_NONE);
    const lakeIndex = new Uint16Array(root.lakeIndex).fill(0xffff);
    lakeIndex[cellIdx] = 0;
    const syntheticParent: LatticeGrid = {
      ...root,
      dry: true,
      rainMm: 50,
      flags,
      levelM,
      down,
      lakeIndex,
      lakes: [
        {
          levelM: lakeH,
          areaM2: root.cellM * root.cellM,
          maxDepthM: 40,
          outletCell: -1,
          cellCount: 1,
          flags: LAKE_CLOSED | LAKE_SALTY,
          polygon: new Float32Array(0),
        },
      ],
      crossings: [],
    };

    const sub = buildSubLattice(ctx, syntheticParent, cellIdx);
    expect(sub.lakes.length).toBeGreaterThan(0);
    const refinedLake = sub.lakes[0];
    expect(refinedLake).toBeDefined();
    expect(((refinedLake?.flags ?? 0) & LAKE_CLOSED) !== 0).toBe(true);
    expect(((refinedLake?.flags ?? 0) & LAKE_SALTY) !== 0).toBe(true);
    expect(((refinedLake?.flags ?? 0) & LAKE_EPHEMERAL) !== 0).toBe(false);

    const carved = prepareSubLattice(ctx, sub);
    expect(carved.lakeDry[0]).toBe(0);

    // Query via CarveSet fineGrid right in the middle of the refined closed lake -> kind === lake.
    const blockM = sub.nx * sub.cellM;
    const fg = createFineCarveGrid();
    fg.blockM = blockM;
    fg.cellM = sub.cellM;
    fg.subDiv = sub.nx;
    fg.blocksAround = Math.round(ctx.spec.circumferenceM / blockM);
    fg.bi0 = Math.floor(floorMod(sub.originS, ctx.spec.circumferenceM) / blockM);
    fg.bj0 = Math.floor(sub.originU / blockM);
    fg.cols = 1;
    fg.rows = 1;
    fg.blocks = [carved];
    const set = createCarveSet();
    set.ctx = ctx;
    set.provinces = [carved];
    set.fineGrid = fg;
    const info = emptyWaterInfo();
    const sMid = floorMod(sub.originS + 0.5 * blockM, ctx.spec.circumferenceM);
    const uMid = sub.originU + 0.5 * blockM;
    const h = carveInSet(set, sMid, uMid, lakeH - 5, false, info);
    expect(h).toBeLessThan(lakeH);
    expect(info.kind).toBe(WATER_KIND_IDS.lake);
    expect(info.surfaceM).toBe(lakeH);
  });

  it('keeps multi-block lakes wet across 2-block edges and 4-block corners without artificial shores', () => {
    const ctx = getCtx('orbital');
    const cellM = fineLeafCellM(ctx);
    const blockM = fineBlockEdgeM(ctx);
    const subDiv = Math.round(blockM / cellM);
    const n = subDiv * subDiv;
    const lakeH = Math.fround(500);

    // Build a 2x2 grid of 4 identical fully-flooded leaf blocks sharing `lakeH`.
    const makeLakeBlock = (bi: number, bj: number): ProvinceCarve => ({
      provinceId: bi * 10 + bj,
      originS: bi * blockM,
      originU: bj * blockM,
      cellM,
      nx: subDiv,
      ny: subDiv,
      spanS: blockM,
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
      bucketStart: new Int32Array((subDiv + 2) * (subDiv + 2) + 1),
      bucketItems: new Int32Array(0),
      bucketPad: 1,
      lakeIndex: new Uint16Array(n).fill(0),
      lakeLevel: Float64Array.from([lakeH]),
      lakeDepth: Float64Array.from([30]),
      lakeDry: Uint8Array.from([0]),
      lakeNear: new Uint8Array(n).fill(1),
      gullyDir: new Uint8Array(n).fill(255),
    });

    const b00 = makeLakeBlock(2, 0);
    const b10 = makeLakeBlock(3, 0);
    const b01 = makeLakeBlock(2, 1);
    const b11 = makeLakeBlock(3, 1);
    const fg = createFineCarveGrid();
    fg.blockM = blockM;
    fg.cellM = cellM;
    fg.subDiv = subDiv;
    fg.blocksAround = Math.round(ctx.spec.circumferenceM / blockM);
    fg.bi0 = 2;
    fg.bj0 = 0;
    fg.cols = 2;
    fg.rows = 2;
    fg.blocks = [b00, b10, b01, b11];
    const set = createCarveSet();
    set.ctx = ctx;
    set.provinces = [b00, b10, b01, b11];
    set.fineGrid = fg;

    // 2-block vertical edge, 2-block horizontal edge, and exact 4-block corner must all stay wet.
    const probes: [number, number][] = [
      [3 * blockM, 0.5 * blockM],
      [2.5 * blockM, 1 * blockM],
      [3 * blockM, 1 * blockM],
      [3 * blockM - 1, 1 * blockM + 1],
    ];
    const info = emptyWaterInfo();
    for (const [s, u] of probes) {
      const carved = carveInSet(set, s, u, lakeH + 5, false, info);
      expect(carved).toBeLessThan(lakeH);
      expect(info.kind).toBe(WATER_KIND_IDS.lake);
      expect(info.surfaceM).toBe(lakeH);
    }
  });

  it('preserves river reach across leaf-block boundaries and diagonal crossing quadrants via 1-cell halos', () => {
    const ctx = getCtx('orbital');
    const provId = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
    const root = networkAsGrid(generateWaterNetwork(ctx, provId), ctx);
    let cellIdx = -1;
    for (let c = 0; c < root.flags.length; c++) {
      const f = root.flags[c] as number;
      if (
        (f & CELL_IN) !== 0 &&
        (f & (CELL_SEA | CELL_LAKE)) === 0 &&
        (root.levelM[c] as number) > 100
      ) {
        cellIdx = c;
        break;
      }
    }
    expect(cellIdx).toBeGreaterThanOrEqual(0);

    // Place a large wet river entering at the exact bottom-left corner (0, 0) of `cellIdx`
    // (as in a diagonal crossing from the SW neighbour). Its inflow segment starts at (0, 0),
    // so points in the NW (-dx, +dy) and SE (+dx, -dy) quadrants outside the leaf block must
    // still query that segment through the 1-cell CSR bucket halo.
    const ci = cellIdx % root.nx;
    const cj = Math.floor(cellIdx / root.nx);
    const originS = root.originS + ci * root.cellM;
    const originU = root.originU + cj * root.cellM;
    const baseH = root.levelM[cellIdx] as number;
    const cleanDown = new Uint8Array(root.down).fill(DOWN_NONE);
    cleanDown[cellIdx] = DOWN_OUTFLOW;
    const syntheticParent: LatticeGrid = {
      ...root,
      dry: false,
      rainMm: 800,
      down: cleanDown,
      crossings: [
        {
          sM: floorMod(originS, ctx.spec.circumferenceM),
          uM: originU,
          heightM: Math.fround(baseH),
          dischargeM3s: 12_000,
          perennialM3s: 12_000,
          ephemeral: false,
          dir: 0,
          cell: cellIdx,
          provinceBorder: false,
          tag: 'diag:corner-in',
        },
        {
          sM: floorMod(originS + root.cellM, ctx.spec.circumferenceM),
          uM: originU + root.cellM,
          heightM: Math.fround(baseH - 20),
          dischargeM3s: 12_000,
          perennialM3s: 12_000,
          ephemeral: false,
          dir: 1,
          cell: cellIdx,
          provinceBorder: false,
          tag: 'diag:corner-out',
        },
      ],
    };

    const sub = buildSubLattice(ctx, syntheticParent, cellIdx);
    const carved = prepareSubLattice(ctx, sub);
    expect(carved.bucketPad).toBe(1);

    const blockM = sub.nx * sub.cellM;
    const biSelf = Math.floor(floorMod(sub.originS, ctx.spec.circumferenceM) / blockM);
    const bjSelf = Math.floor(sub.originU / blockM);
    const fg = createFineCarveGrid();
    fg.blockM = blockM;
    fg.cellM = sub.cellM;
    fg.subDiv = sub.nx;
    fg.blocksAround = Math.round(ctx.spec.circumferenceM / blockM);
    fg.bi0 = biSelf - 1;
    fg.bj0 = bjSelf - 1;
    fg.cols = 2;
    fg.rows = 2;
    fg.blocks = [null, null, null, carved];
    const set = createCarveSet();
    set.ctx = ctx;
    set.provinces = [carved];
    set.fineGrid = fg;

    // Query in the NW (-5 m, +5 m) and SE (+5 m, -5 m) quadrants just outside corner (0, 0):
    // both lie inside the 1-cell halo of `carved` and within the river's channel half-width.
    const info = emptyWaterInfo();
    const cornerS = floorMod(sub.originS, ctx.spec.circumferenceM);
    const cornerU = sub.originU;
    for (const [ds, du] of [
      [-5, 5],
      [5, -5],
      [-5, -5],
    ] as const) {
      const qS = floorMod(cornerS + ds, ctx.spec.circumferenceM);
      const qU = cornerU + du;
      const h = carveInSet(set, qS, qU, baseH + 20, false, info);
      expect(h).toBeLessThan(baseH);
      expect(info.kind).toBe(WATER_KIND_IDS.river);
    }
  });
});

describe('end-to-end waterAt, generateTile & determinism on large rings', () => {
  it('reproduces byte-identical leaf sub-lattices after cache clear and matches waterAt with L0 tiles', () => {
    for (const preset of LARGE_PRESETS) {
      const ctx = getCtx(preset);
      const water = createWater(ctx);
      const ts0 = Math.floor(ctx.tilesAround0 * 0.37);
      const s = 17.5;
      const u = ctx.halfWidthM * 0.12;

      const leafA = fineSubLatticeAt(ctx, ts0, s, u);
      expect(leafA).not.toBeNull();
      if (!leafA) throw new Error('unreachable');
      expect(leafA.cellM).toBeLessThanOrEqual(MAX_FINE_CELL_M);
      checkSubTree(leafA);

      const sAbs = floorMod(ts0 * TILE_BASE_M + s, ctx.spec.circumferenceM);
      expect(cellIndexAt(ctx, leafA, sAbs, u)).toBeGreaterThanOrEqual(0);

      // Clear cache and rebuild: byte-identical arrays and crossings.
      clearFineLatticeCache(ctx);
      clearFineCarveCache(ctx);
      const leafB = fineSubLatticeAt(ctx, ts0, s, u);
      expect(leafB).not.toBeNull();
      if (!leafB) throw new Error('unreachable');
      expect(leafB.flags).toEqual(leafA.flags);
      expect(leafB.down).toEqual(leafA.down);
      expect(leafB.levelM).toEqual(leafA.levelM);
      expect(leafB.dischargeM3s).toEqual(leafA.dischargeM3s);
      expect(leafB.widthM).toEqual(leafA.widthM);
      expect(leafB.depthM).toEqual(leafA.depthM);
      expect(leafB.speedMps).toEqual(leafA.speedMps);
      expect(leafB.crossings).toEqual(leafA.crossings);

      // Find a wet fine channel segment on land and verify waterAt + L0 tile agreement.
      let foundWet = false;
      for (let shift = 0; shift < 12 && !foundWet; shift++) {
        const probeTs0 = Math.floor((ctx.tilesAround0 * (0.07 + shift * 0.08)) % ctx.tilesAround0);
        const probeU = ctx.halfWidthM * (shift % 2 === 0 ? 0.15 : -0.22);
        const leaf = fineSubLatticeAt(ctx, probeTs0, 0, probeU);
        if (!leaf || leaf.dry) continue;
        const carved = prepareSubLattice(ctx, leaf);
        for (let k = 0; k < carved.count; k++) {
          if (((carved.flags[k] as number) & (4 | 8 | 16)) !== 0) continue; // skip dry / fade
          if ((carved.ha[k] as number) < 1.0) continue;
          const dx = (carved.bx[k] as number) - (carved.ax[k] as number);
          const dy = (carved.by[k] as number) - (carved.ay[k] as number);
          const len = Math.sqrt(dx * dx + dy * dy);
          if (len <= 0) continue;
          const rs =
            0.5 * ((carved.ax[k] as number) + (carved.bx[k] as number)) +
            (-dy / len) * (carved.m1[k] as number);
          const ru =
            0.5 * ((carved.ay[k] as number) + (carved.by[k] as number)) +
            (dx / len) * (carved.m1[k] as number);
          const segS = floorMod(carved.originS + rs, ctx.spec.circumferenceM);
          const segU = carved.originU + ru;
          const segTs0 = Math.floor(segS / TILE_BASE_M);
          const w = water.waterAt(segTs0, segS - segTs0 * TILE_BASE_M, segU);
          if (w.kind !== 'river' && w.kind !== 'stream') continue;
          expect(w.depthM).toBeGreaterThan(0);
          expect(Math.hypot(w.flowS, w.flowU)).toBeGreaterThan(0);

          // Level-0 tile over this fine channel must agree bit for bit with waterAt & heightAt.
          const key = { level: 0, ts: segTs0, tu: Math.floor(segU / TILE_QUADS) };
          const tile = generateTile(ctx, key);
          expect(tile.waterKind).toBeDefined();
          let wetVerts = 0;
          for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy += 4) {
            for (let vx = 0; vx < TILE_MATERIAL_SAMPLES; vx += 4) {
              const m = vy * TILE_MATERIAL_SAMPLES + vx;
              const vu = key.tu * TILE_QUADS + vy;
              const wv = water.waterAt(key.ts, vx, vu);
              expect(tile.waterKind?.[m]).toBe(WATER_KIND_IDS[wv.kind]);
              if (wv.kind !== 'none') {
                wetVerts++;
                expect(tile.waterSurface?.[m]).toBe(Math.fround(wv.surfaceM));
              }
              expect(tile.heights[(vy + 1) * (TILE_MATERIAL_SAMPLES + 2) + vx + 1]).toBe(
                Math.fround(heightAt(ctx, key.ts, vx, vu)),
              );
            }
          }
          expect(wetVerts).toBeGreaterThan(0);
          foundWet = true;
          break;
        }
      }
      expect(foundWet, `expected a wet 2 km river/stream on ${preset}`).toBe(true);
    }
  }, 60_000);

  it('covers rim-straddling coarse/fine border rows on great and aligned +halfWidthM edges (#842)', () => {
    // Great ring: halfWidthM (800,000,000 m) is not a multiple of cellM0 (8,388,608 m),
    // leaving 3,082.24 km inside both rims whose enclosing row centre sits outside ±halfWidthM.
    const gCtx = getCtx('great');
    for (const u of [
      -gCtx.halfWidthM,
      -gCtx.halfWidthM + 10_000,
      gCtx.halfWidthM - 10_000,
      gCtx.halfWidthM,
    ]) {
      expect(resolveCoarseCell(gCtx, 1000, u)).not.toBeNull();
      expect(fineSubLatticeAt(gCtx, 16, 0, u)).not.toBeNull();
      expect(fineCarveBlockAt(gCtx, 1000, u)).not.toBeNull();
    }

    // Tuned ring with width aligned to exact integer multiples of fineBlockEdgeM / latticeCellM.
    const { spec: alignedSpec } = ringSpecFromName('edge-aligned', {
      ...presets.tuned,
      widthM: 10_485_760,
    });
    const alignedCtx = ringContext(alignedSpec);
    expect(resolveCoarseCell(alignedCtx, 1000, -alignedCtx.halfWidthM)).not.toBeNull();
    expect(resolveCoarseCell(alignedCtx, 1000, alignedCtx.halfWidthM)).not.toBeNull();
    expect(fineSubLatticeAt(alignedCtx, 16, 0, -alignedCtx.halfWidthM)).not.toBeNull();
    expect(fineSubLatticeAt(alignedCtx, 16, 0, alignedCtx.halfWidthM)).not.toBeNull();
    expect(fineCarveBlockAt(alignedCtx, 1000, -alignedCtx.halfWidthM)).not.toBeNull();
    expect(fineCarveBlockAt(alignedCtx, 1000, alignedCtx.halfWidthM)).not.toBeNull();

    const gathered: ProvinceCarve[] = [];
    gatherFineCarves(
      alignedCtx,
      1000,
      64,
      alignedCtx.halfWidthM - 64,
      alignedCtx.halfWidthM,
      gathered,
    );
    expect(gathered.length).toBeGreaterThan(0);

    // Non-finite inputs return null instead of poisoning caches.
    expect(resolveCoarseCell(alignedCtx, 1000, Number.NaN)).toBeNull();
    expect(fineSubLatticeAt(alignedCtx, Number.NaN, 0, 0)).toBeNull();
    expect(fineCarveBlockAt(alignedCtx, 1000, Number.POSITIVE_INFINITY)).toBeNull();

    // Fine-grid gully carving at exact +halfWidthM on a block-aligned ring resolves the interior rim block (#1195).
    const rimSet = createCarveSet();
    gatherFineCarves(
      alignedCtx,
      1000,
      64,
      alignedCtx.halfWidthM - 64,
      alignedCtx.halfWidthM,
      rimSet.provinces,
      rimSet.fineGridBuf,
    );
    rimSet.ctx = alignedCtx;
    rimSet.fineGrid = rimSet.fineGridBuf;
    const hRimGully = carveInSet(rimSet, 1000, alignedCtx.halfWidthM, 500, true, null);
    expect(Number.isFinite(hRimGully)).toBe(true);
    expect(hRimGully).toBeLessThanOrEqual(500);
  });

  it('produces collision-free fineBlockCacheKey values on wide open rings beyond |bj| >= 65536 (#1195)', () => {
    // Previously bi * 131072 + (bj + 65536) collided (bi, 65536) with (bi + 1, -65536).
    expect(fineBlockCacheKey(10, 65_536)).not.toBe(fineBlockCacheKey(11, -65_536));
    expect(fineBlockCacheKey(10, -65_537)).not.toBe(fineBlockCacheKey(9, 65_535));
    expect(fineBlockCacheKey(100, 100_000)).not.toBe(fineBlockCacheKey(101, -31_072));
    // Standard ring range stays numeric for fast Map lookup.
    expect(typeof fineBlockCacheKey(12_345, -24_414)).toBe('number');
    expect(typeof fineBlockCacheKey(12_345, 24_414)).toBe('number');
    // Large bi exceeding MAX_SAFE_INTEGER / stride falls back cleanly without collision.
    expect(fineBlockCacheKey(70_000_000_000, 0)).not.toBe(fineBlockCacheKey(70_000_000_001, 0));
  });

  it('guards non-finite cell sizes, extreme ts0/sw overflow, OOB crossings, and nullish inputs', () => {
    // subDivForCellM must return 1 (not 16) on non-finite or non-positive inputs.
    expect(subDivForCellM(Number.NaN)).toBe(1);
    expect(subDivForCellM(Number.POSITIVE_INFINITY)).toBe(1);
    expect(subDivForCellM(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(subDivForCellM(0)).toBe(1);
    expect(subDivForCellM(-4096)).toBe(1);

    // Nullish context guards on query and builder entrypoints.
    expect(needsFineLattice(null as never)).toBe(false);
    expect(fineSubLatticeAt(null as never, 0, 0, 0)).toBeNull();
    expect(fineCarveBlockAt(null as never, 0, 0)).toBeNull();
    expect(resolveCoarseCell(null as never, 0, 0)).toBeNull();
    expect(cellIndexAt(null as never, null as never, 0, 0)).toBe(-1);
    expect(() => fineLeafCellM(null as never)).toThrow(RangeError);
    expect(() => fineNestingDepth(null as never)).toThrow(RangeError);
    expect(() => fineBlockEdgeM(null as never)).toThrow(RangeError);
    expect(() => prepareSubLattice(null as never, null as never)).toThrow(RangeError);
    const emptyOut: ProvinceCarve[] = [];
    gatherFineCarves(null as never, 0, 100, -100, 100, emptyOut);
    expect(emptyOut).toHaveLength(0);

    // Extreme finite ts0 (ts0 * TILE_BASE_M = Infinity) wraps modulo tilesAround0 cleanly.
    const oCtx = getCtx('orbital');
    const hugeTs0 = 1e307;
    expect(Number.isFinite(hugeTs0)).toBe(true);
    expect(Number.isFinite(hugeTs0 * TILE_BASE_M)).toBe(false);
    const wrappedSub = fineSubLatticeAt(oCtx, hugeTs0, 1000, 0);
    const expectedSub = fineSubLatticeAt(oCtx, floorMod(hugeTs0, oCtx.tilesAround0), 1000, 0);
    expect(wrappedSub).not.toBeNull();
    expect(wrappedSub?.originS).toBe(expectedSub?.originS);
    const baseSub = fineSubLatticeAt(oCtx, 0, 1000, 0);

    // Extreme finite sw in resolveCoarseCell wraps cleanly instead of NaN.
    const resolvedExtreme = resolveCoarseCell(oCtx, 1e308, 0);
    expect(resolvedExtreme).not.toBeNull();

    // OOB crossing cell indices (>= nx * ny) in prepareSubLattice must be ignored cleanly.
    expect(baseSub).not.toBeNull();
    const oobSub = {
      ...(baseSub as NonNullable<typeof baseSub>),
      crossings: [
        ...(baseSub as NonNullable<typeof baseSub>).crossings,
        {
          sM: 1000,
          uM: 0,
          heightM: 10,
          dischargeM3s: 50,
          perennialM3s: 50,
          ephemeral: false,
          dir: 0 as const,
          cell: 999_999,
          provinceBorder: true,
          tag: 'oob-inflow',
        },
      ],
    };
    const carvedOob = prepareSubLattice(oCtx, oobSub);
    const carvedBase = prepareSubLattice(oCtx, baseSub as NonNullable<typeof baseSub>);
    expect(carvedOob.count).toBe(carvedBase.count);
  });
});

describe('budget', () => {
  // Real budget: BUDGETS.waterNetworkMs (50 ms); fails only at 10x (AGENTS.md rule 9).
  it('refines coarse cells down to 2 km well inside BUDGETS.waterNetworkMs on orbital, tuned and great', async () => {
    for (const preset of LARGE_PRESETS) {
      const ctx = getCtx(preset);
      const ts0 = Math.floor(ctx.tilesAround0 * 0.42);
      const u = ctx.halfWidthM * 0.1;
      const warm = fineSubLatticeAt(ctx, ts0, 0, u);
      expect(warm).not.toBeNull();
      const provId = warm?.provinceId ?? 0;
      const root = networkAsGrid(generateWaterNetwork(ctx, provId));
      const cells = findDrainingCells(root, 4);
      expect(cells.length).toBeGreaterThan(0);

      clearFineLatticeCache(ctx);
      const leafM = await measureBudget(
        () => {
          for (const { from } of cells) {
            let cur: LatticeGrid = root;
            let idx = from;
            while (cur.cellM > MAX_FINE_CELL_M) {
              const sub = buildSubLattice(ctx, cur, idx);
              cur = sub;
              const out = sub.crossings.find((x) => x.dir === 1);
              idx = out && out.cell >= 0 ? out.cell : Math.floor((sub.nx * sub.ny) / 2);
            }
          }
        },
        { rounds: 3, warmups: 1 },
      );
      const perLeafMs = leafM.ms / cells.length;
      const perLeafNormMs = leafM.normalisedMs / cells.length;

      const sAbs = floorMod(ts0 * TILE_BASE_M, ctx.spec.circumferenceM);
      fineCarveBlockAt(ctx, sAbs, u);
      const lookups = 5000;
      let sink = 0;
      const lookupM = await measureBudget(
        () => {
          for (let i = 0; i < lookups; i++) {
            const b = fineCarveBlockAt(ctx, sAbs + (i & 63), u);
            if (b) sink += b.count;
          }
        },
        { rounds: 3, warmups: 1, pauseMs: 0 },
      );
      const lookupUs = (lookupM.ms * 1000) / lookups;
      expect(sink).toBeGreaterThanOrEqual(0);

      console.log(
        `fine water lattice ${preset} (depth ${fineNestingDepth(ctx)}, leaf ${fineLeafCellM(ctx)} m): ` +
          `${perLeafMs.toFixed(2)} ms/leaf (${perLeafNormMs.toFixed(2)} ms norm, runner ${leafM.runnerFactor.toFixed(2)}, budget ${BUDGETS.waterNetworkMs} ms), ` +
          `cached lookup ${lookupUs.toFixed(3)} us`,
      );
      expect(perLeafNormMs).toBeLessThan(10 * BUDGETS.waterNetworkMs);
    }
  }, 60_000);

  // Measure cold and warm L12 tile generation on orbital, tuned and great (issue #340 / PR #452).
  it('bounds cold and warm L12 tile generation with O(1) fine-grid lookup', async () => {
    for (const preset of LARGE_PRESETS) {
      const ctx = getCtx(preset);
      // Warm depth-0 province network (budgeted separately under waterNetworkMs) then clear fine caches.
      generateTile(ctx, { level: 12, ts: 0, tu: 0 });
      clearFineCarveCache(ctx);
      clearFineLatticeCache(ctx);
      // Re-warm just the depth-0 root grid for the L12 tile centre so we measure leaf prep + tile gen.
      const centerS = floorMod(131_072, ctx.spec.circumferenceM);
      const prov = provinceIdAt(ctx, Math.floor(centerS / TILE_BASE_M), 0, 0);
      expect(prov).toBeGreaterThanOrEqual(0);

      const tCold0 = Date.now();
      const coldTile = generateTile(ctx, { level: 12, ts: 0, tu: 0 });
      const coldMs = Date.now() - tCold0;

      let warmTile = coldTile;
      const warmM = await measureBudget(
        () => {
          warmTile = generateTile(ctx, { level: 12, ts: 0, tu: 0 });
        },
        { rounds: 5, warmups: 1 },
      );

      expect(warmTile.heights).toEqual(coldTile.heights);
      console.log(
        `L12 tile ${preset}: cold=${coldMs.toFixed(2)} ms (incl. depth-0 + fine prep), warm=${warmM.ms.toFixed(2)} ms (${warmM.normalisedMs.toFixed(2)} ms norm, runner ${warmM.runnerFactor.toFixed(2)}, budget ${BUDGETS.tileGenMs} ms)`,
      );
      // Real budget: BUDGETS.tileGenMs (4 ms); test limit 10x = 40 ms on warm tile (AGENTS.md rule 9).
      expect(warmM.normalisedMs).toBeLessThan(10 * BUDGETS.tileGenMs);
    }
  }, 60_000);

  it('retains all prepared fine carve blocks across repeated L11 and L12 gathers without LRU self-eviction (#6561)', () => {
    for (const preset of LARGE_PRESETS) {
      for (const terrainVersion of [1, 2] as const) {
        const spec = {
          ...ringSpecFromName(`fine-lru-${preset}-v${terrainVersion}`, presets[preset]).spec,
          terrainVersion,
        };
        const ctx = ringContext(spec);
        clearFineCarveCache(ctx);
        for (const level of [11, 12] as const) {
          const step = 1 << level;
          const sMid = (TILE_QUADS / 2) * step;
          const halfS = (TILE_QUADS / 2 + 1) * step;
          const u0 = -step;
          const u1 = (TILE_QUADS + 1) * step;
          const first: ProvinceCarve[] = [];
          const second: ProvinceCarve[] = [];
          const grid = createFineCarveGrid();
          gatherFineCarves(ctx, sMid, halfS, u0, u1, first, grid);
          gatherFineCarves(ctx, sMid, halfS, u0, u1, second, grid);
          expect(first.length, `${preset} v${terrainVersion} L${level}`).toBeGreaterThan(0);
          expect(second.length, `${preset} v${terrainVersion} L${level}`).toBe(first.length);
          for (let i = 0; i < first.length; i++) {
            expect(second[i], `${preset} v${terrainVersion} L${level} block ${i}`).toBe(first[i]);
          }
        }
      }
    }
  });
});
