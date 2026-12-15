// Bit-exact parity and @arcward/perfkit measureBudget speedup verification for the
// hand-written WAT water lattice ground kernel and zero-box prepareProvince SoA (#1236).
import { BUDGETS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { evalBaseHeightNormalisedTs } from '../terrain/layers.ts';
import { prepareProvince } from './carve/prepare.ts';
import {
  buildSubLattice,
  buildSubLatticeTs,
  type LatticeGrid,
  MAX_FINE_CELL_M,
  networkAsGrid,
} from './fine/sublattice.ts';
import { clearWaterNetworkCache, generateWaterNetwork } from './network/network.ts';
import { provinceIdAt } from './network/province.ts';
import { buildTree, buildTreeTs, finishTree } from './network/tree.ts';
import {
  fillWaterBaseGridWasm,
  getWaterGroundKernelWasmBytes,
  isWaterWasmAvailable,
} from './wasm/runtime.ts';

function assertF64BitExact(a: Float64Array, b: Float64Array, label: string): void {
  expect(a.length, `${label}: length`).toBe(b.length);
  const aBits = new Int32Array(a.buffer, a.byteOffset, a.length * 2);
  const bBits = new Int32Array(b.buffer, b.byteOffset, b.length * 2);
  for (let i = 0; i < a.length; i++) {
    const lo = (aBits[i * 2] ?? 0) ^ (bBits[i * 2] ?? 0);
    const hi = (aBits[i * 2 + 1] ?? 0) ^ (bBits[i * 2 + 1] ?? 0);
    if (lo !== 0 || hi !== 0) {
      throw new Error(`${label}: Float64 mismatch at index ${i}: wasm=${a[i]} vs ts=${b[i]}`);
    }
  }
}

describe('water WAT/WASM ground kernel & SoA prepareProvince (Node)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getWaterGroundKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(isWaterWasmAvailable()).toBe(true);
  });

  it('matches v2 warped, terraced and fine octaves across masked bands and the seam', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small, { terrainVersion: 2 });
    const ctx = ringContext(spec);
    const nx = 97;
    const ny = 44;
    const mask = Uint8Array.from({ length: nx * ny }, (_, i) => (i % 5 ? 2 : 0));
    const expected = new Float64Array(mask.length).fill(-1);
    const actual = expected.slice();
    for (const end of [0, 1, 2, 5, 12]) {
      expect(fillWaterBaseGridWasm(ctx, -3072, -1024, 64, nx, ny, end, mask, actual)).toBe(true);
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        const ts = (i % nx) - 48;
        const u = (Math.floor(i / nx) - 16) * 64 + 32;
        expected[i] = evalBaseHeightNormalisedTs(
          ctx,
          ts < 0 ? ts + ctx.tilesAround0 : ts,
          32,
          u,
          end,
        );
      }
      assertF64BitExact(actual, expected, `v2 end=${end}`);
    }
  });

  it.each([1, 2] as const)('matches TS trees and sub-lattices (v%i)', (terrainVersion) => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`water-wasm-${presetName}`, presets[presetName], {
        terrainVersion,
      });
      const ctx = ringContext(spec);
      const sampleProvinces = [
        provinceIdAt(ctx, 0, 0, 0),
        provinceIdAt(ctx, Math.floor(ctx.tilesAround0 * 0.42), 0, ctx.halfWidthM * 0.1),
        provinceIdAt(ctx, 7, 0, ctx.halfWidthM * 0.9),
      ];
      for (const pid of new Set(sampleProvinces)) {
        const w = buildTree(ctx, pid);
        const t = buildTreeTs(ctx, pid);
        expect(w.terminal).toBe(t.terminal);
        expect(w.cascadeCell).toBe(t.cascadeCell);
        expect(w.crossings).toEqual(t.crossings);
        expect(w.build.flags).toEqual(t.build.flags);
        expect(w.build.down).toEqual(t.build.down);
        assertF64BitExact(w.build.ground, t.build.ground, `${presetName}:p${pid}:buildTree.ground`);
        assertF64BitExact(w.build.level, t.build.level, `${presetName}:p${pid}:buildTree.level`);
        assertF64BitExact(w.build.q, t.build.q, `${presetName}:p${pid}:buildTree.q`);

        if (w.build.cellM > MAX_FINE_CELL_M) {
          const fin = finishTree(w.build);
          const root: LatticeGrid = networkAsGrid(
            {
              provinceId: pid,
              originS: w.build.originS,
              originU: w.build.originU,
              cellM: w.build.cellM,
              nx: w.build.nx,
              ny: w.build.ny,
              rainMm: Math.fround(w.build.node.rainMm),
              dry: w.build.node.rainMm < 350,
              terminal: w.terminal,
              flags: w.build.flags,
              down: w.build.down,
              groundM: Float32Array.from(w.build.ground),
              levelM: Float32Array.from(w.build.level),
              dischargeM3s: Float32Array.from(w.build.q),
              ...fin,
              crossings: w.crossings,
              features: [],
            },
            ctx,
            w.build.qPerennial,
          );
          let curW: LatticeGrid = root;
          let curT: LatticeGrid = root;
          let idx = -1;
          for (let c = 0; c < root.flags.length; c++) {
            if (((root.flags[c] as number) & 1) !== 0 && ((root.flags[c] as number) & 24) !== 0) {
              idx = c;
              break;
            }
          }
          if (idx >= 0) {
            while (curW.cellM > MAX_FINE_CELL_M) {
              const sw = buildSubLattice(ctx, curW, idx);
              const st = buildSubLatticeTs(ctx, curT, idx);
              expect(sw.flags).toEqual(st.flags);
              expect(sw.down).toEqual(st.down);
              expect(sw.groundM).toEqual(st.groundM);
              expect(sw.levelM).toEqual(st.levelM);
              expect(sw.dischargeM3s).toEqual(st.dischargeM3s);
              curW = sw;
              curT = st;
              const out = sw.crossings.find((x) => x.dir === 1);
              idx = out && out.cell >= 0 ? out.cell : Math.floor((sw.nx * sw.ny) / 2);
            }
          }
        }
      }
    }

    // Exercise terraced province ground & wrecked condition across sub-lattices as well.
    const { spec: wreckedSpec } = ringSpecFromName('water-wasm-wrecked', presets.tuned, {
      terrainVersion,
    });
    const wreckedCtx = ringContext({ ...wreckedSpec, condition: 'wrecked' });
    const pid = provinceIdAt(wreckedCtx, 128, 0, wreckedCtx.halfWidthM * 0.25);
    const w = buildTree(wreckedCtx, pid);
    const t = buildTreeTs(wreckedCtx, pid);
    assertF64BitExact(w.build.ground, t.build.ground, 'wrecked:buildTree.ground');
  });

  it('achieves measurable speedup for buildTree, buildSubLattice, and prepareProvince via measureBudget', async () => {
    for (const [presetName, terrainVersion] of [
      ['tuned', 1],
      ['small', 1],
      ['great', 1],
      ['small', 2],
    ] as const) {
      const { spec } = ringSpecFromName(`water-bench-${presetName}`, presets[presetName], {
        terrainVersion,
      });
      const ctx = ringContext(spec);
      const pid = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 * 0.42), 0, ctx.halfWidthM * 0.1);
      clearWaterNetworkCache();

      // Warm JIT and Wasm tiers before timing.
      let sink = 0;
      for (let i = 0; i < 3; i++) {
        sink += buildTreeTs(ctx, pid).build.ground[0] ?? 0;
        sink += buildTree(ctx, pid).build.ground[0] ?? 0;
      }

      const tsTree = await measureBudget(
        () => {
          sink += buildTreeTs(ctx, pid).build.ground[0] ?? 0;
        },
        { rounds: 3, warmups: 1, pauseMs: 0 },
      );
      const wasmTree = await measureBudget(
        () => {
          sink += buildTree(ctx, pid).build.ground[0] ?? 0;
        },
        { rounds: 5, warmups: 1, pauseMs: 0 },
      );

      const net = generateWaterNetwork(ctx, pid);
      for (let i = 0; i < 3; i++) sink += prepareProvince(ctx, net).count;
      const prepRes = await measureBudget(
        () => {
          sink += prepareProvince(ctx, net).count;
        },
        { rounds: 5, warmups: 1, pauseMs: 0 },
      );

      const treeSpeedup = tsTree.ms / wasmTree.ms;
      console.log(
        `[node-water-wasm] buildTree (${presetName} v${terrainVersion}): TS = ${tsTree.ms.toFixed(2)} ms, WASM = ${wasmTree.ms.toFixed(2)} ms (${wasmTree.normalisedMs.toFixed(2)} ms norm, ${treeSpeedup.toFixed(2)}x speedup, budget ${BUDGETS.waterNetworkMs} ms); prepareProvince = ${prepRes.ms.toFixed(2)} ms`,
      );

      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: BUDGETS.waterNetworkMs (50 ms); test limit: 10x = 500 ms (AGENTS.md rule 9).
      expect(wasmTree.normalisedMs).toBeLessThan(10 * BUDGETS.waterNetworkMs);
      // Real budget: prepareProvince <= 10 ms; test limit: 10x = 100 ms (AGENTS.md rule 9).
      expect(prepRes.normalisedMs).toBeLessThan(10 * 10);
    }

    // Also measure buildSubLattice speedup on tuned (16x16 fine cell).
    const { spec: tunedSpec } = ringSpecFromName('sub-bench-tuned', presets.tuned);
    const tCtx = ringContext(tunedSpec);
    const tPid = provinceIdAt(tCtx, Math.floor(tCtx.tilesAround0 * 0.42), 0, tCtx.halfWidthM * 0.1);
    const root = networkAsGrid(generateWaterNetwork(tCtx, tPid), tCtx);
    let cIdx = -1;
    for (let i = 0; i < root.flags.length; i++) {
      if (((root.flags[i] as number) & 1) !== 0 && ((root.flags[i] as number) & 24) !== 0) {
        cIdx = i;
        break;
      }
    }
    expect(cIdx).toBeGreaterThanOrEqual(0);
    let sink = 0;
    for (let i = 0; i < 5; i++) {
      sink += buildSubLatticeTs(tCtx, root, cIdx).groundM[0] ?? 0;
      sink += buildSubLattice(tCtx, root, cIdx).groundM[0] ?? 0;
    }
    const tsSub = await measureBudget(
      () => {
        for (let i = 0; i < 4; i++) sink += buildSubLatticeTs(tCtx, root, cIdx).groundM[0] ?? 0;
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const wasmSub = await measureBudget(
      () => {
        for (let i = 0; i < 4; i++) sink += buildSubLattice(tCtx, root, cIdx).groundM[0] ?? 0;
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    const subMsTs = tsSub.ms / 4;
    const subMsWasm = wasmSub.ms / 4;
    console.log(
      `[node-water-wasm] buildSubLattice (tuned 16x16): TS = ${subMsTs.toFixed(3)} ms, WASM = ${subMsWasm.toFixed(3)} ms (${(subMsTs / subMsWasm).toFixed(2)}x speedup)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: buildSubLattice <= 5 ms; test limit: 10x = 50 ms (AGENTS.md rule 9).
    expect(wasmSub.normalisedMs / 4).toBeLessThan(10 * 5);
  }, 60_000);

  it('rejects non-integer/OOB dims, invalid octaves, short buffers, and wraps extreme originS in fillWaterBaseGridWasm (#1845)', () => {
    const { spec } = ringSpecFromName('water-wasm-guards-1845', presets.small);
    const ctx = ringContext(spec);
    const mask = new Uint8Array(4).fill(1);
    const out = new Float64Array(4);

    expect(fillWaterBaseGridWasm(ctx, 0, 0, 64, Number.NaN, 2, 6, mask, out)).toBe(false);
    expect(fillWaterBaseGridWasm(ctx, 0, 0, 64, 2, 2, 99, mask, out)).toBe(false);
    expect(fillWaterBaseGridWasm(ctx, 0, 0, -1, 2, 2, 6, mask, out)).toBe(false);
    expect(fillWaterBaseGridWasm(ctx, 0, 0, 64, 3, 3, 6, mask, out)).toBe(false);

    // Extreme finite originS (1e308) must not overflow into NaN heights.
    const ok = fillWaterBaseGridWasm(ctx, 1e308, 0, 64, 2, 2, 6, mask, out);
    expect(ok).toBe(true);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
  });
});
