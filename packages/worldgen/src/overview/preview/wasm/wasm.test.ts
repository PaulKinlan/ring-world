import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OverviewData } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { generateWaterNetwork } from '../../../water/network/network.ts';
import { packNetwork } from '../../../water/network/pack.ts';
import {
  addNetworkToOverview,
  addPackedNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  createOverviewInlandWaterForSpec,
  overviewProvinceOrder,
} from '../../inland-water.ts';
import { overviewSize } from '../../overview.ts';
import { OVERVIEW_INLAND_WATER_KERNEL_WASM_B64 } from './bytes.ts';
import {
  accumulatePackedNetworkWasm,
  applyInlandWaterBandWasm,
  disposeInlandWaterWasmInstance,
  isInlandWaterWasmActive,
  setInlandWaterWasmFallbackForTest,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

afterEach(() => {
  setInlandWaterWasmFallbackForTest(false);
});

describe('worldgen overview/preview inland-water WAT/WASM parity & memory safety (#1587)', () => {
  it('compiles synchronously <= 4,096 B with 0 imports, Fixed-Width SIMD (0 Relaxed SIMD), and bounded (1, 512) pages', () => {
    const raw = Buffer.from(OVERVIEW_INLAND_WATER_KERNEL_WASM_B64, 'base64');
    expect(raw.byteLength).toBeGreaterThan(0);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    const onDisk = readFileSync(join(wasmDir, 'inland-water-kernel.wasm'));
    expect(Buffer.compare(raw, onDisk)).toBe(0);
    const mod = new WebAssembly.Module(raw);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(1 * 65_536);
    expect(() => mem.grow(512)).toThrow(RangeError);

    const wat = readFileSync(join(wasmDir, 'inland-water-kernel.wat'), 'utf8');
    expect(wat).toContain('f32x4.');
    expect(wat).toContain('i8x16.');
    expect(wat).not.toMatch(/\brelaxed_/);
    expect(isInlandWaterWasmActive()).toBe(true);
  });

  it('matches pure-TS bit-for-bit on odd widths (1x1, 3x5, 17x13, 257x9), dry bands, IEEE-754 boundary need, and idle disposal', () => {
    const bishop = ringSpecFromName('amber-reach-odd', presets.bishop).spec;
    const dims: ReadonlyArray<[number, number]> = [
      [1, 1],
      [3, 5],
      [17, 13],
      [257, 9],
    ];
    for (const [W, H] of dims) {
      const wWasm = createOverviewInlandWaterForSpec(bishop, W, H);
      const wTs = createOverviewInlandWaterForSpec(bishop, W, H);
      // Craft IEEE-754 boundary covers straddling `need` (f64 strictly between adjacent f32s).
      const need = 0.5 * wWasm.texelS * wWasm.texelU;
      const nf = Math.fround(need);
      const total = W * H;
      for (let i = 0; i < total; i++) {
        const cov = i % 5 === 0 ? nf : i % 5 === 1 ? nf * 1.0001 : i % 5 === 2 ? nf * 0.9999 : 0;
        wWasm.coverM2[i] = cov;
        wTs.coverM2[i] = cov;
        wWasm.levelM[i] = -10 + (i % 7);
        wTs.levelM[i] = -10 + (i % 7);
      }
      const makeBand = (): OverviewData => {
        const alb = new Uint8Array(total * 4);
        if (total > 0) alb[3] = 255; // coarse sea at texel 0
        return {
          ringKey: wWasm.ringKey,
          width: W,
          height: H,
          rows: [0, H],
          albedo: alb,
          heights: new Float32Array(total).fill(50),
        };
      };
      const bW = makeBand();
      const bT = makeBand();
      setInlandWaterWasmFallbackForTest(false);
      const cW = applyInlandWater(wWasm, bW);
      setInlandWaterWasmFallbackForTest(true);
      const cT = applyInlandWater(wTs, bT);
      expect(cW, `${W}x${H}`).toBe(cT);
      expect(bW.albedo, `${W}x${H}`).toEqual(bT.albedo);
      expect(bW.heights, `${W}x${H}`).toEqual(bT.heights);
      expect(wWasm.stamped, `${W}x${H}`).toEqual(wTs.stamped);
    }

    // Dry band fast path returns false without modifying band buffers.
    setInlandWaterWasmFallbackForTest(false);
    const wDry = createOverviewInlandWaterForSpec(bishop, 33, 7);
    const bDry: OverviewData = {
      ringKey: wDry.ringKey,
      width: 33,
      height: 7,
      rows: [0, 7],
      albedo: new Uint8Array(33 * 7 * 4).fill(42),
      heights: new Float32Array(33 * 7).fill(99),
    };
    expect(applyInlandWater(wDry, bDry)).toBe(false);
    expect(bDry.albedo[0]).toBe(42);

    // Deterministic second-chance idle disposal without Date.now().
    vi.useFakeTimers();
    disposeInlandWaterWasmInstance();
    const OrigInstance = WebAssembly.Instance;
    let instCount = 0;
    const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
      mod: WebAssembly.Module,
      imports?: WebAssembly.Imports,
    ) {
      instCount++;
      return new OrigInstance(mod, imports);
    } as unknown as typeof WebAssembly.Instance);
    try {
      applyInlandWater(wDry, bDry);
      expect(instCount).toBe(1);
      for (let i = 0; i < 3; i++) {
        vi.advanceTimersByTime(500);
        applyInlandWater(wDry, bDry);
      }
      expect(instCount).toBe(1);
      vi.advanceTimersByTime(2_500);
      applyInlandWater(wDry, bDry);
      expect(instCount).toBe(2);
    } finally {
      spy.mockRestore();
      disposeInlandWaterWasmInstance();
      vi.useRealTimers();
    }
  });

  it('matches pure TypeScript bit-for-bit across all 300 bishop packed provinces and band stamps', () => {
    const bishop = ringSpecFromName('amber-reach-wasm', presets.bishop).spec;
    const ctx = ringContext(bishop);
    const [W, H] = overviewSize(bishop);
    const provIds = overviewProvinceOrder(ctx, 0);
    const packed = provIds.map((id) => packNetwork(generateWaterNetwork(ctx, id)));

    setInlandWaterWasmFallbackForTest(false);
    const wWasm = createOverviewInlandWaterForSpec(bishop, W, H);
    const touchedWasm: ([number, number] | null)[] = [];
    for (const buf of packed) {
      touchedWasm.push(addPackedNetworkToOverview(bishop, wWasm, buf));
    }

    setInlandWaterWasmFallbackForTest(true);
    expect(isInlandWaterWasmActive()).toBe(false);
    const wTs = createOverviewInlandWaterForSpec(bishop, W, H);
    const touchedTs: ([number, number] | null)[] = [];
    for (const buf of packed) {
      touchedTs.push(addPackedNetworkToOverview(bishop, wTs, buf));
    }

    expect(touchedWasm).toEqual(touchedTs);
    expect(wWasm.coverM2).toEqual(wTs.coverM2);
    expect(wWasm.levelM).toEqual(wTs.levelM);

    // Compare partial band stamping with pre-existing coarse sea alpha=255 + dirtyRows slices.
    const makeBand = (): OverviewData => {
      const albedo = new Uint8Array(W * Math.floor(H / 2) * 4);
      // Mark column 0 as coarse sea (alpha === 255) so inland water preserves coarse sea.
      for (let row = 0; row < Math.floor(H / 2); row++) {
        const o = row * W * 4;
        albedo[o] = 10;
        albedo[o + 1] = 20;
        albedo[o + 2] = 30;
        albedo[o + 3] = 255;
      }
      return {
        ringKey: wWasm.ringKey,
        width: W,
        height: H,
        rows: [Math.floor(H / 4), Math.floor((H * 3) / 4)],
        albedo,
        heights: new Float32Array(W * Math.floor(H / 2)).fill(200),
      };
    };

    const bandWasm = makeBand();
    const bandTs = makeBand();

    setInlandWaterWasmFallbackForTest(false);
    const changedWasm = applyInlandWater(wWasm, bandWasm, [
      Math.floor(H / 4),
      Math.floor((H * 3) / 4),
    ]);

    setInlandWaterWasmFallbackForTest(true);
    const changedTs = applyInlandWater(wTs, bandTs, [Math.floor(H / 4), Math.floor((H * 3) / 4)]);

    expect(changedWasm).toBe(changedTs);
    expect(bandWasm.albedo).toEqual(bandTs.albedo);
    expect(bandWasm.heights).toEqual(bandTs.heights);
    expect(wWasm.stamped).toEqual(wTs.stamped);

    // Ensure JS-side addNetworkToOverview marks resident WASM mirror dirty when interleaved.
    setInlandWaterWasmFallbackForTest(false);
    const mixedW = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, mixedW, generateWaterNetwork(ctx, provIds[0] ?? 0));
    const singleBand = {
      ringKey: mixedW.ringKey,
      width: W,
      height: H,
      rows: [0, H] as [number, number],
      albedo: new Uint8Array(W * H * 4),
      heights: new Float32Array(W * H).fill(150),
    };
    const expectedMixed = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, expectedMixed, generateWaterNetwork(ctx, provIds[0] ?? 0));
    setInlandWaterWasmFallbackForTest(true);
    const expectedBand = {
      ...singleBand,
      albedo: singleBand.albedo.slice(),
      heights: singleBand.heights.slice(),
    };
    applyInlandWater(expectedMixed, expectedBand);

    setInlandWaterWasmFallbackForTest(false);
    applyInlandWater(mixedW, singleBand);
    expect(singleBand.albedo).toEqual(expectedBand.albedo);
    expect(singleBand.heights).toEqual(expectedBand.heights);
  });

  it('meets Rule-9 measureBudget limits across packed accumulation and Great-Ring band stamping', async () => {
    const bishop = ringSpecFromName('amber-reach-bench', presets.bishop).spec;
    const ctx = ringContext(bishop);
    const [bW, bH] = overviewSize(bishop);
    const provIds = overviewProvinceOrder(ctx, 0).slice(0, 64);
    const packed = provIds.map((id) => packNetwork(generateWaterNetwork(ctx, id)));

    const accWasm = await measureBudget(
      () => {
        const w = createOverviewInlandWaterForSpec(bishop, bW, bH);
        for (const buf of packed) addPackedNetworkToOverview(bishop, w, buf);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );

    setInlandWaterWasmFallbackForTest(true);
    const accTs = await measureBudget(
      () => {
        const w = createOverviewInlandWaterForSpec(bishop, bW, bH);
        for (const buf of packed) addPackedNetworkToOverview(bishop, w, buf);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    setInlandWaterWasmFallbackForTest(false);

    // Great Ring 16384x32 band stamping benchmark
    const gw = 16_384;
    const gh = 32;
    const great = ringSpecFromName('great-water-stamp-bench', presets.great).spec;
    const wGreat = createOverviewInlandWaterForSpec(great, gw, gh);
    for (let i = 0; i < gw * gh; i += 3) {
      wGreat.coverM2[i] = wGreat.texelS * wGreat.texelU * 0.75;
      wGreat.levelM[i] = -25;
    }
    const gBand = {
      ringKey: wGreat.ringKey,
      width: gw,
      height: gh,
      rows: [0, gh] as [number, number],
      albedo: new Uint8Array(gw * gh * 4),
      heights: new Float32Array(gw * gh).fill(120),
    };

    const stampWasm = await measureBudget(
      () => {
        gBand.albedo.fill(0);
        gBand.heights.fill(120);
        wGreat.stamped.fill(0);
        applyInlandWater(wGreat, gBand);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );

    setInlandWaterWasmFallbackForTest(true);
    const stampTs = await measureBudget(
      () => {
        gBand.albedo.fill(0);
        gBand.heights.fill(120);
        wGreat.stamped.fill(0);
        applyInlandWater(wGreat, gBand);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    setInlandWaterWasmFallbackForTest(false);

    console.info(
      `worldgen overview/inland-water addPacked(64): wasm=${accWasm.normalisedMs.toFixed(4)} ms vs ts=${accTs.normalisedMs.toFixed(4)} ms (${(accTs.normalisedMs / Math.max(1e-6, accWasm.normalisedMs)).toFixed(2)}x)`,
    );
    console.info(
      `worldgen overview/inland-water applyInlandWater(16384x32): wasm=${stampWasm.normalisedMs.toFixed(4)} ms vs ts=${stampTs.normalisedMs.toFixed(4)} ms (${(stampTs.normalisedMs / Math.max(1e-6, stampWasm.normalisedMs)).toFixed(2)}x)`,
    );

    // Real budgets: <= 5 ms addPacked(64), <= 5 ms applyInlandWater(16384x32); 10x CI ceilings per Rule 9.
    expect(accWasm.normalisedMs).toBeLessThan(5 * 10);
    expect(stampWasm.normalisedMs).toBeLessThan(5 * 10);
  });

  it('guards byte caps, buffer lengths, packed layout bounds, and row ranges without throwing or trapping (#1924)', () => {
    const bishop = ringSpecFromName('amber-reach-guard', presets.bishop).spec;
    const w = createOverviewInlandWaterForSpec(bishop, 16, 8);
    const tinyBuf = new ArrayBuffer(16);

    // Oversized dimensions exceeding 256 MiB cap or short backing buffers return undefined cleanly.
    const hugeW = { ...w, width: 100_000, height: 100_000 };
    expect(
      accumulatePackedNetworkWasm(hugeW, bishop.widthM, tinyBuf, 4, 4, 0, 0, 0, 0, 10),
    ).toBeUndefined();
    expect(
      accumulatePackedNetworkWasm(w, bishop.widthM, tinyBuf, 8, 8, 0, 0, 0, 0, 10),
    ).toBeUndefined();
    expect(accumulatePackedNetworkWasm(w, 0, tinyBuf, 1, 1, 0, 0, 0, 0, 10)).toBeUndefined();
    expect(
      accumulatePackedNetworkWasm(w, bishop.widthM, tinyBuf, 1, 1, 10, 0, 0, 0, 10),
    ).toBeUndefined();
    expect(
      accumulatePackedNetworkWasm(w, bishop.widthM, tinyBuf, 1, 1, 0, 0, Number.NaN, 0, 10),
    ).toBeUndefined();

    // applyInlandWaterBandWasm: invalid row slices, short band arrays, and non-finite need return undefined.
    const band: OverviewData = {
      ringKey: w.ringKey,
      width: 16,
      height: 8,
      rows: [0, 8],
      albedo: new Uint8Array(16 * 8 * 4),
      heights: new Float32Array(16 * 8),
    };
    expect(applyInlandWaterBandWasm(w, band, 0, -1, 4, 1)).toBeUndefined();
    expect(applyInlandWaterBandWasm(w, band, 0, 6, 4, 1)).toBeUndefined();
    expect(applyInlandWaterBandWasm(w, band, 0, 0, 12, 1)).toBeUndefined();
    expect(applyInlandWaterBandWasm(w, band, 0, 0, 4, Number.NaN)).toBeUndefined();
    expect(
      applyInlandWaterBandWasm(w, { ...band, albedo: new Uint8Array(8) }, 0, 0, 4, 1),
    ).toBeUndefined();
    expect(
      applyInlandWaterBandWasm({ ...w, stamped: new Uint8Array(4) }, band, 0, 0, 4, 1),
    ).toBeUndefined();
  });
});
