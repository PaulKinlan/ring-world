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
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { heightAt } from '../../terrain/layers.ts';
import { generateTile } from '../../terrain/tile.ts';
import type { ProvinceCarve } from '../carve/prepare.ts';
import { provinceCrossings } from '../network/crossings.ts';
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
    expect(subDivForCellM(32768)).toBe(16);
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
});

describe('budget', () => {
  // Real budget: BUDGETS.waterNetworkMs (50 ms); fails only at 10x (AGENTS.md rule 9).
  it('refines coarse cells down to 2 km well inside BUDGETS.waterNetworkMs on orbital, tuned and great', () => {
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
      const t0 = performance.now();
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
      const perLeafMs = (performance.now() - t0) / cells.length;

      const sAbs = floorMod(ts0 * TILE_BASE_M, ctx.spec.circumferenceM);
      fineCarveBlockAt(ctx, sAbs, u);
      const lookups = 5000;
      const t1 = performance.now();
      let sink = 0;
      for (let i = 0; i < lookups; i++) {
        const b = fineCarveBlockAt(ctx, sAbs + (i & 63), u);
        if (b) sink += b.count;
      }
      const lookupUs = ((performance.now() - t1) * 1000) / lookups;
      expect(sink).toBeGreaterThanOrEqual(0);

      console.log(
        `fine water lattice ${preset} (depth ${fineNestingDepth(ctx)}, leaf ${fineLeafCellM(ctx)} m): ` +
          `${perLeafMs.toFixed(2)} ms/leaf (budget ${BUDGETS.waterNetworkMs} ms), ` +
          `cached lookup ${lookupUs.toFixed(3)} us`,
      );
      expect(perLeafMs).toBeLessThan(10 * BUDGETS.waterNetworkMs);
    }
  }, 60_000);
});
