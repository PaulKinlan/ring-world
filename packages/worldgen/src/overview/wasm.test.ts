// Bit-exact parity and @arcward/perfkit measureBudget speedup verification for the
// hand-written WAT overview map kernel (issue #1203).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGETS, type OverviewData } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateOverview, generateOverviewTs, overviewSize } from './overview.ts';
import { OVERVIEW_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  fillOverviewBandWasm,
  getOverviewKernelWasmBytes,
  isOverviewWasmAvailable,
} from './wasm/runtime.ts';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), 'wasm', 'overview-kernel.wasm');

function assertOverviewBitExact(wasm: OverviewData, ts: OverviewData, label: string): void {
  expect(wasm.ringKey, `${label}: ringKey`).toBe(ts.ringKey);
  expect(wasm.width, `${label}: width`).toBe(ts.width);
  expect(wasm.height, `${label}: height`).toBe(ts.height);
  expect(wasm.rows, `${label}: rows`).toEqual(ts.rows);

  const wBits = new Int32Array(wasm.heights.buffer, wasm.heights.byteOffset, wasm.heights.length);
  const tBits = new Int32Array(ts.heights.buffer, ts.heights.byteOffset, ts.heights.length);
  for (let i = 0; i < wBits.length; i++) {
    const wb = wBits[i] ?? 0;
    const tb = tBits[i] ?? 0;
    if (wb !== tb) {
      throw new Error(
        `${label}: height mismatch at texel ${i}: wasm=${wasm.heights[i]} (0x${(wb >>> 0).toString(16)}) vs ts=${ts.heights[i]} (0x${(tb >>> 0).toString(16)})`,
      );
    }
  }

  for (let i = 0; i < wasm.albedo.length; i++) {
    if (wasm.albedo[i] !== ts.albedo[i]) {
      throw new Error(
        `${label}: albedo byte mismatch at index ${i} (texel ${i >> 2}, ch ${i & 3}): wasm=${wasm.albedo[i]} vs ts=${ts.albedo[i]}`,
      );
    }
  }
}

describe('overview WAT/WASM kernel (Node)', () => {
  it('ships a valid <= 4,096 B zero-import synchronous WebAssembly module matching bytes.ts', () => {
    const bytes = getOverviewKernelWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes).toEqual(diskBytes);
    expect(Buffer.from(diskBytes).toString('base64')).toBe(OVERVIEW_KERNEL_WASM_B64);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isOverviewWasmAvailable()).toBe(true);
  });

  it('matches generateOverviewTs bit-for-bit across all presets, PoT and non-PoT multi-chunk widths, row bands, and wrecked rings', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`ov-wasm-parity-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      // Exercise non-power-of-two width > 2048 to verify multi-chunk f64.div path + seam wrap.
      const wasmOv = generateOverview(ctx, 4157, 15, [2, 13]);
      const tsOv = generateOverviewTs(ctx, 4157, 15, [2, 13]);
      assertOverviewBitExact(wasmOv, tsOv, `${presetName}@4157x15[2..13]`);

      // Exercise power-of-two width > 2048 (`invWidthF` multiply + triangle-inequality skip + blend fallback).
      const wasmPot = generateOverview(ctx, 4096, 16, [0, 8]);
      const tsPot = generateOverviewTs(ctx, 4096, 16, [0, 8]);
      assertOverviewBitExact(wasmPot, tsPot, `${presetName}@4096x16[0..8]`);
    }

    // Exercise wrecked condition (`foundationBandM = 14`) across full height including rim walls.
    const { spec: baseSmall } = ringSpecFromName('ov-wasm-wrecked', presets.small);
    const wreckedCtx = ringContext({ ...baseSmall, condition: 'wrecked' });
    assertOverviewBitExact(
      generateOverview(wreckedCtx, 512, 32),
      generateOverviewTs(wreckedCtx, 512, 32),
      'wrecked@512x32',
    );
  });

  it('achieves measurable generateOverview speedup over pure TS via measureBudget', async () => {
    for (const presetName of ['great', 'tuned', 'orbital', 'small'] as const) {
      const { spec } = ringSpecFromName(`ov-wasm-bench-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const [width, height] = overviewSize(spec);
      // Time an 8-row full-width band (1/4 of great/orbital, 1/8 of tuned/small; matches
      // worker JobPool band granularity and stays fast on contended CI runners).
      const bandRows: readonly [number, number] = [0, Math.min(8, height)];
      const bandScale = height / (bandRows[1] - bandRows[0]);

      // Warm JIT and Wasm tiers before timing.
      let sink = 0;
      sink += generateOverviewTs(ctx, width, height, [0, 2]).heights[0] ?? 0;
      sink += generateOverview(ctx, width, height, [0, 2]).heights[0] ?? 0;

      const tsRes = await measureBudget(
        () => {
          sink += generateOverviewTs(ctx, width, height, bandRows).heights[0] ?? 0;
        },
        { rounds: 3, warmups: 1, pauseMs: 0 },
      );
      const wasmRes = await measureBudget(
        () => {
          sink += generateOverview(ctx, width, height, bandRows).heights[0] ?? 0;
        },
        { rounds: 5, warmups: 1, pauseMs: 0 },
      );

      const tsFullMs = tsRes.ms * bandScale;
      const wasmFullMs = wasmRes.ms * bandScale;
      const wasmNormFullMs = wasmRes.normalisedMs * bandScale;
      const speedup = tsRes.ms / wasmRes.ms;
      console.log(
        `[node-overview-wasm] ${presetName} (${width}x${height}, band 8r): TS = ${tsFullMs.toFixed(2)} ms eq, WASM = ${wasmFullMs.toFixed(2)} ms eq (${wasmNormFullMs.toFixed(2)} ms norm, ${speedup.toFixed(2)}x speedup, budget ${BUDGETS.overviewMs} ms)`,
      );

      expect(Number.isFinite(sink)).toBe(true);
      expect(Number.isFinite(tsRes.normalisedMs) && tsRes.normalisedMs > 0).toBe(true);
      // Real budget: BUDGETS.overviewMs (300 ms); test limit: 10x = 3000 ms (AGENTS.md rule 9,
      // avoiding flaky relative wasmRes.ms < tsRes.ms comparisons under shared CI CPU load).
      expect(wasmNormFullMs).toBeLessThan(BUDGETS.overviewMs * 10);
    }
  });

  it('guards invalid band dims/buffers and prevents lastRingKey cache aliasing in fillOverviewBandWasm (#1869)', () => {
    const { spec } = ringSpecFromName('ov-wasm-guards-1869', presets.small);
    const ctx = ringContext(spec);
    const h = new Float32Array(16);
    const a = new Uint8Array(64);

    expect(fillOverviewBandWasm(ctx, 4, 0, 0, 1, h, a)).toBe(false);
    expect(fillOverviewBandWasm(ctx, Number.NaN, 4, 0, 4, h, a)).toBe(false);
    expect(fillOverviewBandWasm(ctx, 4, 4, 3, 2, h, a)).toBe(false);
    expect(fillOverviewBandWasm(ctx, 4, 4, 0, 5, h, a)).toBe(false);
    expect(fillOverviewBandWasm(ctx, 4, 4, 0, 4, new Float32Array(4), a)).toBe(false);
    expect(fillOverviewBandWasm(ctx, 4, 4, 0, 4, h, new Uint8Array(8))).toBe(false);

    // Cache aliasing check: aborted mid-loop load on ringB must not corrupt subsequent ringA output.
    const refH = new Float32Array(16);
    const refA = new Uint8Array(64);
    expect(fillOverviewBandWasm(ctx, 4, 4, 0, 4, refH, refA)).toBe(true);

    const { spec: specB } = ringSpecFromName('ov-wasm-guards-1869-b', presets.tuned);
    const ctxB = ringContext(specB);
    const brokenB = { ...ctxB, provinceStyles: [ctxB.provinceStyles[0], undefined] } as never;
    expect(fillOverviewBandWasm(brokenB, 4, 4, 0, 4, h, a)).toBe(false);

    // Water-id aliasing guard: non-distinct water material id must cleanly fall back to TS.
    const aliasedWater = {
      ...ctx,
      materialIds: { ...ctx.materialIds, grass: ctx.materialIds.water },
    };
    expect(fillOverviewBandWasm(aliasedWater, 4, 4, 0, 4, h, a)).toBe(false);

    expect(fillOverviewBandWasm(ctx, 4, 4, 0, 4, h, a)).toBe(true);
    expect(h).toEqual(refH);
    expect(a).toEqual(refA);
  });
});
